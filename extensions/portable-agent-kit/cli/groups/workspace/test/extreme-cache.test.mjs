import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { execute as workspace } from '../index.mjs';
import { execute as delivery } from '../../delivery/index.mjs';
import { createValidationCache } from '../cache.mjs';
import { canonicalJSON, sha256, exitFor, envelope } from '../../../common/core.mjs';
import { fixture, trusted, context, workspaceOptions, writeOptions, put } from './fixtures.mjs';
import { cacheAuthority } from './cache-provider.mjs';

const EXTREME_BYTES = 257 * 1024 * 1024;
const metadataIdentity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mode', 'mtimeNs', 'ctimeNs'].map(key => [key, stat[key].toString()]));
async function sparse(file, size = EXTREME_BYTES) {
  const handle = await fs.open(file, 'w', 0o600); try { await handle.truncate(size); await handle.sync(); } finally { await handle.close(); }
  const stat = await fs.lstat(file, { bigint: true }); assert.equal(stat.size, BigInt(size)); assert(stat.blocks * 512n < stat.size); return stat;
}
async function created(t) {
  const f = await fixture(t); f.cache = path.join(f.root, 'cache'); await fs.mkdir(f.cache);
  const result = await workspace({ action: 'create', options: workspaceOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(result), 0, canonicalJSON(result)); f.createdFile = result.data.path; return f;
}
const options = f => ({ manifest: f.createdFile, 'cache-root': f.cache, ...writeOptions });
async function extreme(f) {
  const warm = await workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(warm), 0, canonicalJSON(warm));
  const target = path.join(f.cache, `${warm.data.cache.entries[0].key}.json`); const stat = await sparse(target); return { target, stat };
}
function assertMetadataMiss(result, target, stat) {
  assert(result.data.cache.entries.some(entry => !entry.hit && !entry.stored && entry.diagnostic === 'cache-miss-oversized'));
  const proof = result.provenance.find(p => p.path === target && p.identityKind === 'metadata'); assert(proof); assert.equal(proof.contentHash, 'not-read'); assert.equal(proof.length, stat.size.toString()); assert.deepEqual(proof.metadataIdentity, metadataIdentity(stat)); assert.equal(Object.hasOwn(proof, 'sha256'), false);
}

for (const group of ['workspace', 'delivery']) test(`cache-poison-and-live-guard: ${group} retains a sparse 257 MiB metadata-only cache miss`, async t => {
  const f = await created(t); const run = group === 'workspace' ? () => workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f)) }) : () => delivery({ action: 'check', options: { task: f.taskFile, repo: f.repo, base: f.base, candidate: f.candidateFile, 'cache-root': f.cache, ...writeOptions }, context: context(cacheAuthority(f)) });
  const warm = await run(); assert.equal(exitFor(warm), 0, canonicalJSON(warm)); const target = path.join(f.cache, `${warm.data.cache.entries[0].key}.json`); const before = await sparse(target); const names = (await fs.readdir(f.cache)).sort();
  const result = await run(); assert.equal(exitFor(result), 0, canonicalJSON(result)); assertMetadataMiss(result, target, before); const after = await fs.lstat(target, { bigint: true }); assert.deepEqual(metadataIdentity(after), metadataIdentity(before)); assert.equal(after.blocks, before.blocks); assert.deepEqual((await fs.readdir(f.cache)).sort(), names);
  // Source/patch checks must still run; no success can be inferred from retained cache corruption.
  if (group === 'workspace') await put(path.join(f.output, 'a.txt'), 'changed source bytes');
  else { f.candidate.data.files[0].patch = f.candidate.data.files[0].patch.replace('@@ -1,2 +1,2 @@', '@@ -2,2 +2,2 @@'); await put(f.candidateFile, f.candidate); }
  const mismatch = await run(); assert.equal(exitFor(mismatch), 1, canonicalJSON(mismatch)); assert(mismatch.diagnostics.some(d => d.code === (group === 'workspace' ? 'content-mismatch' : 'patch-mismatch'))); assertMetadataMiss(mismatch, target, before); assert.deepEqual(metadataIdentity(await fs.lstat(target, { bigint: true })), metadataIdentity(before));
});

test('addition: extreme cache miss reruns actual schema validation instead of trusting metadata', async t => {
  const f = await created(t); const schema = await put(path.join(f.root, 'fixture.schema.json'), { type: 'object', properties: { version: { const: '2.0.0' } } }); const inputHash = sha256(await fs.readFile(f.manifest));
  const run = async () => {
    const cache = await createValidationCache({ group: 'workspace', action: 'verify', options: { manifest: f.manifest, 'cache-root': f.cache, ...writeOptions }, adapters: cacheAuthority(f), schemaPaths: [schema] });
    return cache.run(async () => { const findings = await cache.validate(f.workspace, schema, inputHash); return envelope('workspace', 'verify', { outcome: findings.valid ? 'success' : 'mismatch', data: { findings } }); });
  };
  const warm = await run(); assert.equal(exitFor(warm), 1); const target = path.join(f.cache, `${warm.data.cache.entries[0].key}.json`); const before = await sparse(target);
  const result = await run(); assert.equal(exitFor(result), 1, canonicalJSON(result)); assert.equal(result.data.findings.valid, false); assert(result.data.findings.diagnostics.some(d => d.keyword === 'const')); assertMetadataMiss(result, target, before); assert.deepEqual(metadataIdentity(await fs.lstat(target, { bigint: true })), metadataIdentity(before));
});

for (const change of ['inode', 'size', 'mode', 'mtime']) test(`traversal-links-and-root-races: extreme cache ${change} identity change refuses persistence`, async t => {
  const f = await created(t); const { target, stat } = await extreme(f); let calls = 0; let foreignIdentity;
  const adapters = cacheAuthority(f, { onCacheHeld: async () => {
    if (++calls !== 3) return;
    if (change === 'inode') { const replacement = path.join(f.root, 'replacement'); await sparse(replacement); await fs.rename(replacement, target); }
    if (change === 'size') await fs.truncate(target, EXTREME_BYTES + 1);
    if (change === 'mode') await fs.chmod(target, 0o640);
    if (change === 'mtime') await fs.utimes(target, new Date(0), new Date(1000));
    foreignIdentity = metadataIdentity(await fs.lstat(target, { bigint: true }));
  } });
  const result = await workspace({ action: 'verify', options: options(f), context: context(adapters) }); assert.equal(exitFor(result), 2, canonicalJSON(result)); assert(result.diagnostics.some(d => d.code === 'mutation-denied' && d.message === 'Cache entry changed under coordination')); assert.equal(result.data.valid, true); assert.notDeepEqual(foreignIdentity, metadataIdentity(stat)); assert.deepEqual(metadataIdentity(await fs.lstat(target, { bigint: true })), foreignIdentity); assert(result.data.cache.entries.every(e => !e.stored));
});

test('addition: bounded cache growing past the cap is an identity change, not an accepted hit', async t => {
  const f = await created(t); const warm = await workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(warm), 0); const target = path.join(f.cache, `${warm.data.cache.entries[0].key}.json`); let calls = 0;
  const result = await workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f, { onCacheHeld: async () => { if (++calls === 3) await fs.truncate(target, EXTREME_BYTES); } })) });
  assert.equal(exitFor(result), 2, canonicalJSON(result)); assert(result.diagnostics.some(d => d.code === 'mutation-denied' && d.message === 'Cache entry changed under coordination')); assert.equal((await fs.stat(target)).size, EXTREME_BYTES);
});

for (const alias of ['symlink', 'hardlink', 'directory']) test(`traversal-links-and-root-races: oversized cache ${alias} is refused, never classified as a miss`, async t => {
  const f = await created(t); const warm = await workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(warm), 0); const target = path.join(f.cache, `${warm.data.cache.entries[0].key}.json`); await fs.unlink(target);
  const source = path.join(f.root, 'protected-large'); await sparse(source);
  if (alias === 'symlink') await fs.symlink(source, target); if (alias === 'hardlink') await fs.link(source, target); if (alias === 'directory') await fs.mkdir(target);
  const before = metadataIdentity(await fs.lstat(source, { bigint: true })); const result = await workspace({ action: 'verify', options: options(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(result), 2, canonicalJSON(result)); assert(result.diagnostics.some(d => ['unsafe-path', 'unsafe-input'].includes(d.code))); assert(!result.diagnostics.some(d => d.code === 'cache-miss-oversized')); assert.deepEqual(metadataIdentity(await fs.lstat(source, { bigint: true })), before); assert.equal((await fs.lstat(target)).isSymbolicLink(), alias === 'symlink'); assert.equal((await fs.lstat(target)).isDirectory(), alias === 'directory');
});

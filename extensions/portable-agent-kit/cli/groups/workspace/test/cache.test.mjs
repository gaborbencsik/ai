import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { execute as workspace } from '../index.mjs';
import { execute as delivery } from '../../delivery/index.mjs';
import { createValidationCache } from '../cache.mjs';
import { cacheAuthority } from './cache-provider.mjs';
import { canonicalJSON, sha256, exitFor, envelope } from '../../../common/core.mjs';
import { immutableKey, inspectCache, cacheRecord } from '../../../common/validation.mjs';
import { fixture, trusted, context, workspaceOptions, deliveryOptions, writeOptions, put, command } from './fixtures.mjs';
import { repository, preservation } from '../git.mjs';

async function cachedFixture(t) { const f = await fixture(t); f.cache = path.join(f.root, 'cache'); await fs.mkdir(f.cache); return f; }
async function created(t) { const f = await cachedFixture(t); const r = await workspace({ action: 'create', options: workspaceOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(r), 0, canonicalJSON(r)); f.createdFile = r.data.path; return f; }
const verifyOptions = f => ({ manifest: f.createdFile, 'cache-root': f.cache, ...writeOptions });
const checkOptions = f => ({ task: f.taskFile, repo: f.repo, base: f.base, candidate: f.candidateFile, 'cache-root': f.cache, ...writeOptions });
const records = async root => Promise.all((await fs.readdir(root)).sort().map(async name => ({ name, bytes: await fs.readFile(path.join(root, name)) })));

test('cache-hit-and-input-invalidation: workspace immutable validation miss then hit', async t => {
  const f = await created(t); const before = await preservation(await repository(f.repo), f.task.preservationPaths); const adapters = cacheAuthority(f);
  const a = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(a), 0, canonicalJSON(a)); assert(a.data.cache.entries.every(e => !e.hit && e.stored));
  const files = await records(f.cache); const b = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(b), 0, canonicalJSON(b)); assert(b.data.cache.entries.every(e => e.hit && !e.stored)); assert.deepEqual(await records(f.cache), files); assert(b.provenance.some(p => p.path.startsWith(f.cache + path.sep) && p.sha256 === sha256(files[0].bytes) && p.length === files[0].bytes.length));
  for (const file of files) { const r = JSON.parse(file.bytes); assert.deepEqual(Object.keys(r.findings).sort(), ['diagnostics', 'valid']); assert.equal(r.findings.valid, true); assert.equal(inspectCache(r, r.descriptor).hit, true); assert.equal(r.descriptor.configuration.value.settings.projection, 'schema-only'); assert(!JSON.stringify(r.findings).includes('HEAD')); }
  assert.equal((await preservation(await repository(f.repo), f.task.preservationPaths)).sha256, before.sha256);
  const m = JSON.parse(await fs.readFile(f.createdFile)); m.data.createdAt = 'changed-input'; await put(f.createdFile, m);
  const c = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(c), 0, canonicalJSON(c)); assert(c.data.cache.entries.every(e => !e.hit && e.stored)); assert.equal((await fs.readdir(f.cache)).length, files.length * 2);
});

test('cache-hit-and-input-invalidation: real schema bytes and configuration versions', async t => {
  const f = await cachedFixture(t); const schema = await put(path.join(f.root, 'fixture.schema.json'), { type: 'object' }); const inputHash = sha256(await fs.readFile(f.manifest)); const adapters = cacheAuthority(f);
  const run = async configuration => {
    const cache = await createValidationCache({ group: 'workspace', action: 'verify', options: { manifest: f.manifest, 'cache-root': f.cache, ...writeOptions }, adapters, schemaPaths: [schema], configuration });
    return cache.run(async () => { const findings = await cache.validate(f.workspace, schema, inputHash); return envelope('workspace', 'verify', { data: { findings } }); });
  };
  const a = await run({ version: '1.0.0', value: {} }); assert(a.data.cache.entries[0].stored);
  const b = await run({ version: '1.0.0', value: {} }); assert(b.data.cache.entries[0].hit);
  await put(schema, { type: 'object', required: ['version'], properties: { version: { type: 'string' } } }); const c = await run({ version: '1.0.0', value: {} }); assert(c.data.cache.entries[0].stored); assert.notEqual(c.data.cache.entries[0].key, a.data.cache.entries[0].key);
  const d = await run({ version: '1.0.1', value: {} }); assert(d.data.cache.entries[0].stored);
  const e = await run({ version: '1.0.1', value: { applicationRevision: 'different' } }); assert(e.data.cache.entries[0].stored);
});

test('cache-hit-and-input-invalidation: validator identity/version and cache format keys', async t => {
  const f = await created(t); const r = await workspace({ action: 'verify', options: verifyOptions(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(r), 0);
  const record = JSON.parse((await records(f.cache))[0].bytes);
  for (const mutate of [d => { d.validator.version += ';changed'; }, d => { d.validator.identity += ';changed'; }, d => { d.schemaHashes[0] = 'a'.repeat(64); }, d => { d.inputHashes[0] = 'b'.repeat(64); }, d => { d.configuration.version = '1.0.1'; }, d => { d.configuration.value.settings.applicationRevision = 'different'; }]) {
    const d = structuredClone(record.descriptor); mutate(d); assert.notEqual(immutableKey(d), record.key); assert.equal(inspectCache(record, d).hit, false);
  }
  const incompatible = { ...record, version: '2.0.0' }; const { sha256: _hash, ...payload } = incompatible; incompatible.sha256 = sha256(canonicalJSON(payload)); assert.equal(inspectCache(incompatible, record.descriptor).hit, false);
});

for (const damage of ['integrity', 'malformed', 'incomplete', 'format', 'oversized']) test(`cache-poison-and-live-guard: corrupt ${damage} is explicit miss without overwrite`, async t => {
  const f = await created(t); const adapters = cacheAuthority(f); const a = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(a), 0);
  const file = path.join(f.cache, (await fs.readdir(f.cache))[0]); const record = JSON.parse(await fs.readFile(file));
  if (damage === 'integrity') record.sha256 = '0'.repeat(64);
  if (damage === 'incomplete') delete record.findings;
  if (damage === 'format') { record.version = '2.0.0'; const { sha256: _hash, ...payload } = record; record.sha256 = sha256(canonicalJSON(payload)); }
  await put(file, damage === 'malformed' ? '{truncated' : damage === 'oversized' ? Buffer.alloc(1048577, 120) : record); const corrupt = await fs.readFile(file); const count = (await fs.readdir(f.cache)).length;
  const b = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(b), 0, canonicalJSON(b)); assert(b.data.cache.entries.some(e => !e.hit && !e.stored && e.diagnostic.startsWith('cache-miss-'))); assert((await fs.readFile(file)).equals(corrupt)); assert.equal((await fs.readdir(f.cache)).length, count);
});

test('all-mutation-guards: unauthorized cache denies workspace creation before output publication', async t => {
  const f = await cachedFixture(t); for (const adapters of [undefined, cacheAuthority(f, { denyCache: true })]) { const r = await workspace({ action: 'create', options: { ...workspaceOptions(f), 'cache-root': f.cache }, context: context(adapters) }); assert.equal(exitFor(r), 2); assert.deepEqual(await fs.readdir(f.output), []); assert.deepEqual(await fs.readdir(f.cache), []); }
  const r = await workspace({ action: 'verify', options: { manifest: f.manifest, 'cache-root': f.cache }, context: context(cacheAuthority(f)) }); assert.equal(exitFor(r), 2); assert.deepEqual(await fs.readdir(f.cache), []);
});

test('traversal-links-and-root-races: cache overlaps repository, source, output or toolkit', async t => {
  const f = await created(t); const before = await preservation(await repository(f.repo), f.task.preservationPaths); const toolkit = fileURLToPath(new URL('../../../', import.meta.url));
  for (const root of [f.repo, f.output, f.root, toolkit]) { const r = await workspace({ action: 'verify', options: { ...verifyOptions(f), 'cache-root': root }, context: context(cacheAuthority(f)) }); assert.equal(exitFor(r), 2, canonicalJSON(r)); }
  assert.equal((await preservation(await repository(f.repo), f.task.preservationPaths)).sha256, before.sha256); assert.deepEqual(await fs.readdir(f.cache), []);
});

test('cache-poison-and-live-guard: cache hit does not cache workspace bytes/modes or delivery HEAD', async t => {
  const f = await created(t); const adapters = cacheAuthority(f); assert.equal(exitFor(await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) })), 0);
  await put(path.join(f.output, 'a.txt'), 'tampered'); const a = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(a), 1); assert(a.data.cache.entries.every(e => e.hit)); assert(a.diagnostics.some(d => d.code === 'content-mismatch'));
  const check = await delivery({ action: 'check', options: checkOptions(f), context: context(adapters) }); assert.equal(exitFor(check), 0, canonicalJSON(check));
  const foreign = command(f.repo, ['commit-tree', command(f.repo, ['rev-parse', 'HEAD^{tree}']), '-p', f.base], 'external fixture change\n'); command(f.repo, ['update-ref', 'refs/heads/fixture', foreign, f.base]);
  const b = await delivery({ action: 'check', options: checkOptions(f), context: context(adapters) }); assert.equal(exitFor(b), 1, canonicalJSON(b)); assert(b.diagnostics.some(d => d.code === 'base-mismatch')); assert(b.data.cache.entries.some(e => e.hit));
});

test('addition: cache supports all seven actions with independently held mutation leases', async t => {
  const f = await cachedFixture(t); const adapters = cacheAuthority(f);
  const a = await workspace({ action: 'create', options: { ...workspaceOptions(f), 'cache-root': f.cache }, context: context(adapters) }); assert.equal(exitFor(a), 0, canonicalJSON(a)); f.createdFile = a.data.path;
  for (const action of ['verify', 'diff']) { const options = action === 'verify' ? verifyOptions(f) : { left: f.createdFile, right: f.createdFile, 'cache-root': f.cache, ...writeOptions }; const r = await workspace({ action, options, context: context(adapters) }); assert.equal(exitFor(r), 0, canonicalJSON(r)); }
  const check = await delivery({ action: 'check', options: checkOptions(f), context: context(adapters) }); assert.equal(exitFor(check), 0, canonicalJSON(check));
  const p = await delivery({ action: 'prepare', options: { ...deliveryOptions(f), 'cache-root': f.cache }, context: context(adapters) }); assert.equal(exitFor(p), 0, canonicalJSON(p)); f.preparedFile = p.data.path;
  const c = await delivery({ action: 'commit', options: { manifest: f.preparedFile, repo: f.repo, message: 'cached fixture delivery', 'cache-root': f.cache, ...writeOptions }, context: context(adapters) }); assert.equal(exitFor(c), 0, canonicalJSON(c)); f.receiptFile = await put(path.join(f.root, 'receipt.json'), c.data.manifest);
  const v = await delivery({ action: 'verify', options: { manifest: f.receiptFile, repo: f.repo, 'cache-root': f.cache, ...writeOptions }, context: context(adapters) }); assert.equal(exitFor(v), 0, canonicalJSON(v)); assert.equal(v.data.axes.targetOutcome, null);
});

test('addition: cache failure after delivery commit preserves actual publication facts', async t => {
  const f = await cachedFixture(t); const p = await delivery({ action: 'prepare', options: deliveryOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(p), 0); f.preparedFile = p.data.path;
  const r = await delivery({ action: 'commit', options: { manifest: f.preparedFile, repo: f.repo, message: 'cache lease loss fixture', 'cache-root': f.cache, ...writeOptions }, context: context(cacheAuthority(f, { revokeAfterCommit: true })) });
  assert.equal(exitFor(r), 2, canonicalJSON(r)); assert.equal(r.data.published, true); assert.equal(r.data.verified, true); assert.notEqual(command(f.repo, ['rev-parse', 'HEAD']), f.base); assert.deepEqual(await fs.readdir(f.cache), []);
});

test('cache-poison-and-live-guard: cache hit cannot authorize stale delivery commit', async t => {
  const f = await cachedFixture(t); const adapters = cacheAuthority(f); const p = await delivery({ action: 'prepare', options: { ...deliveryOptions(f), 'cache-root': f.cache }, context: context(adapters) }); assert.equal(exitFor(p), 0); f.preparedFile = p.data.path;
  const foreign = command(f.repo, ['commit-tree', command(f.repo, ['rev-parse', 'HEAD^{tree}']), '-p', f.base], 'external fixture update\n'); command(f.repo, ['update-ref', 'refs/heads/fixture', foreign, f.base]);
  const before = await records(f.cache); const r = await delivery({ action: 'commit', options: { manifest: f.preparedFile, repo: f.repo, message: 'must not publish', 'cache-root': f.cache, ...writeOptions }, context: context(adapters) }); assert.equal(exitFor(r), 2); assert(r.data.cache.entries.some(e => e.hit)); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), foreign); assert.deepEqual(await records(f.cache), before);
});

test('all-mutation-guards: existing hits still require fresh cache authority', async t => {
  const f = await created(t); const a = await workspace({ action: 'verify', options: verifyOptions(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(a), 0); const before = await records(f.cache);
  for (const adapters of [undefined, cacheAuthority(f, { denyCache: true })]) { const r = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(r), 2); assert.deepEqual(await records(f.cache), before); }
});

test('traversal-links-and-root-races: changed cache parent and immutable source are refused before writes', async t => {
  const f = await cachedFixture(t); const adapters = cacheAuthority(f, { onCacheAcquire: async () => { await fs.rmdir(f.cache); await fs.symlink(f.repo, f.cache); } });
  const a = await workspace({ action: 'create', options: { ...workspaceOptions(f), 'cache-root': f.cache }, context: context(adapters) }); assert.equal(exitFor(a), 2); assert.deepEqual(await fs.readdir(f.output), []); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base);
  await fs.unlink(f.cache); await fs.mkdir(f.cache); const changed = cacheAuthority(f, { onCacheAcquire: async () => { await put(f.manifest, { ...f.workspace, data: { ...f.workspace.data, createdAt: 'changed after approval' } }); } });
  const b = await workspace({ action: 'create', options: { ...workspaceOptions(f), 'cache-root': f.cache }, context: context(changed) }); assert.equal(exitFor(b), 2); assert.deepEqual(await fs.readdir(f.output), []); assert.deepEqual(await fs.readdir(f.cache), []);
});

test('traversal-links-and-root-races: foreign cache entry and protected hardlink cannot be overwritten', async t => {
  const f = await created(t); const warm = await workspace({ action: 'verify', options: verifyOptions(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(warm), 0); const name = (await fs.readdir(f.cache))[0]; const target = path.join(f.cache, name); await fs.unlink(target);
  let checks = 0; const adapters = cacheAuthority(f, { onCacheHeld: async () => { if (++checks === 3) await put(target, 'foreign cache bytes'); } }); const r = await workspace({ action: 'verify', options: verifyOptions(f), context: context(adapters) }); assert.equal(exitFor(r), 2, canonicalJSON(r)); assert.equal(await fs.readFile(target, 'utf8'), 'foreign cache bytes');
  await fs.unlink(target); const original = await fs.readFile(f.taskFile); await fs.link(f.taskFile, target); const denied = await workspace({ action: 'verify', options: verifyOptions(f), context: context(cacheAuthority(f)) }); assert.equal(exitFor(denied), 2); assert((await fs.readFile(f.taskFile)).equals(original));
});

test('addition: real CLI child cache miss and hit for both groups with a trusted test host', async t => {
  const f = await created(t); const host = fileURLToPath(new URL('../../delivery/test/host.mjs', import.meta.url)); const run = args => { const r = spawnSync(process.execPath, [host, f.root, f.base, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return JSON.parse(r.stdout); };
  const ws = ['workspace', 'verify', '--manifest', f.createdFile, '--cache-root', f.cache, '--allow-write', '--approval', 'trusted-test']; const a = run(ws); assert(a.data.cache.entries.every(e => e.stored)); const b = run(ws); assert(b.data.cache.entries.every(e => e.hit));
  const dv = ['delivery', 'check', '--task', f.taskFile, '--repo', f.repo, '--base', f.base, '--candidate', f.candidateFile, '--cache-root', f.cache, '--allow-write', '--approval', 'trusted-test']; const c = run(dv); assert(c.data.cache.entries.some(e => e.stored)); const d = run(dv); assert(d.data.cache.entries.every(e => e.hit)); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base);
});

test('addition: ordinary CLI cache request fails closed without trusted provider', async t => {
  const f = await created(t); const cli = fileURLToPath(new URL('../../../agent-kit', import.meta.url)); const r = spawnSync(process.execPath, [cli, 'workspace', 'verify', '--manifest', f.createdFile, '--cache-root', f.cache, '--allow-write', '--approval', 'trusted-test'], { encoding: 'utf8' }); assert.equal(r.status, 2); assert.deepEqual(await fs.readdir(f.cache), []);
});

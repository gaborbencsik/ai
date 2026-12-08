import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { execute } from '../index.mjs';
import { canonicalJSON, sha256, exitFor } from '../../../common/core.mjs';
import { IGNORED_LIMITS, ignoredPreservation, preservation, repository, assertIgnoredCoverage } from '../../workspace/git.mjs';
import { fixture, trusted, context, deliveryOptions, writeOptions, command, put } from '../../workspace/test/fixtures.mjs';
const directoryIdentity = s => `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
async function delivered(t) {
  const f = await fixture(t); f.ignoredMember = 'ignored/deep/unlisted.txt';
  await put(path.join(f.repo, f.ignoredMember), 'ignored-one\n');
  const p = await execute({ action: 'prepare', options: deliveryOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(p), 0, canonicalJSON(p)); f.preparedFile = p.data.path;
  const c = await execute({ action: 'commit', options: { manifest: f.preparedFile, repo: f.repo, message: 'ignored preservation fixture', ...writeOptions }, context: context(trusted(f)) }); assert.equal(exitFor(c), 0, canonicalJSON(c)); f.receipt = c.data.manifest; f.receiptFile = await put(path.join(f.root, 'receipt.json'), f.receipt);
  return f;
}
for (const change of ['bytes', 'mode']) test(`optional-sharedindex-and-dirty-preservation: nested ignored ${change} with unchanged directory metadata`, async t => {
  const f = await delivered(t); const target = path.join(f.repo, f.ignoredMember); const parent = path.dirname(target);
  assert(!f.task.preservationPaths.includes(f.ignoredMember)); assert(f.receipt.data.preservation.ignored.files.some(file => file.path === f.ignoredMember)); assert.equal(f.receipt.data.preservation.ignored.complete, true);
  const before = directoryIdentity(await fs.lstat(parent, { bigint: true })); const rootBefore = directoryIdentity(await fs.lstat(path.join(f.repo, 'ignored'), { bigint: true })); const head = command(f.repo, ['rev-parse', 'HEAD']); const index = await fs.readFile(path.join(f.repo, '.git/index'));
  if (change === 'bytes') { const handle = await fs.open(target, 'r+'); try { await handle.write(Buffer.from('ignored-two\n'), 0, 12, 0); await handle.sync(); } finally { await handle.close(); } }
  else await fs.chmod(target, 0o755);
  assert.equal(directoryIdentity(await fs.lstat(parent, { bigint: true })), before); assert.equal(directoryIdentity(await fs.lstat(path.join(f.repo, 'ignored'), { bigint: true })), rootBefore);
  const result = await execute({ action: 'verify', options: { manifest: f.receiptFile, repo: f.repo }, context: context() });
  assert.equal(exitFor(result), 1, canonicalJSON(result)); assert.equal(result.data.committedDelivery, false); assert(result.diagnostics.some(d => d.code === 'preservation-mismatch')); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), head); assert((await fs.readFile(path.join(f.repo, '.git/index'))).equals(index));
});

test('addition: bounded complete ignored inventory includes every nested member and accepts empty inventory', async t => {
  const f = await fixture(t); await put(path.join(f.repo, 'ignored/deep/a.txt'), 'a'); await put(path.join(f.repo, 'ignored/deeper/b.txt'), 'b');
  const repo = await repository(f.repo); const value = await preservation(repo, f.task.preservationPaths, f.task.paths, f.base);
  assertIgnoredCoverage(value); assert.deepEqual(value.ignored.files.map(file => file.path), ['ignored/deep/a.txt', 'ignored/deeper/b.txt', 'ignored/private.txt']); assert.equal(value.ignored.memberCount, 3); assert.deepEqual(value.ignored.limits, IGNORED_LIMITS);
  await fs.rm(path.join(f.repo, 'ignored'), { recursive: true }); const empty = await ignoredPreservation(repo); assert.equal(empty.complete, true); assert.equal(empty.memberCount, 0); assert.equal(empty.inventoryLength, 0); assert.equal(empty.inventorySha256, sha256(Buffer.alloc(0))); assert.deepEqual(empty.files, []);
});

test('addition: ignored member limit fails closed before preparation and never omits descendants', async t => {
  const f = await fixture(t); const index = await fs.readFile(path.join(f.repo, '.git/index'));
  await fs.mkdir(path.join(f.repo, 'ignored/many')); for (let n = 0; n <= IGNORED_LIMITS.maxMembers; n++) await put(path.join(f.repo, `ignored/many/${n}.txt`), 'x');
  for (const action of ['check', 'prepare']) { const r = await execute({ action, options: deliveryOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(r), 2, canonicalJSON(r)); assert(r.diagnostics.some(d => d.code === 'preservation-incomplete' && d.message.includes(String(IGNORED_LIMITS.maxMembers)))); assert.equal(r.data, null); }
  assert.deepEqual(await fs.readdir(f.prepared), []); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base); assert((await fs.readFile(path.join(f.repo, '.git/index'))).equals(index));
});

for (const kind of ['file', 'aggregate']) test(`addition: ignored ${kind} byte limit is refused before hashing large content`, async t => {
  const f = await fixture(t); const size = kind === 'file' ? IGNORED_LIMITS.maxTotalBytes + 1 : IGNORED_LIMITS.maxTotalBytes / 2 + 1;
  for (let n = 0; n < (kind === 'file' ? 1 : 2); n++) { const handle = await fs.open(path.join(f.repo, `ignored/large-${n}`), 'w'); try { await handle.truncate(size); } finally { await handle.close(); } }
  const r = await execute({ action: 'check', options: deliveryOptions(f), context: context() }); assert.equal(exitFor(r), 2, canonicalJSON(r)); assert(r.diagnostics.some(d => d.code === 'preservation-incomplete' && d.message.includes(String(IGNORED_LIMITS.maxTotalBytes)))); assert.equal(r.data, null); assert.deepEqual(await fs.readdir(f.prepared), []);
});

test('addition: Git-omitted ignored repository descendants are preservation-incomplete', async t => {
  const f = await fixture(t); const nested = path.join(f.repo, 'ignored/embedded'); await fs.mkdir(nested, { recursive: true }); command(nested, ['init', '--template=', '-b', 'fixture']); await put(path.join(nested, 'file.txt'), 'nested Git content');
  const r = await execute({ action: 'check', options: deliveryOptions(f), context: context() }); assert.equal(exitFor(r), 2, canonicalJSON(r)); assert(r.diagnostics.some(d => d.code === 'preservation-incomplete')); assert.equal(r.data, null);
});

test('addition: legacy omitted-descendant receipt cannot report verified preservation', async t => {
  const f = await delivered(t); const receipt = structuredClone(f.receipt); delete receipt.data.preservation.ignored; receipt.data.preservation.coverage.ignoredDescendants = 'not-exhaustively-hashed';
  const { sha256: _hash, ...payload } = receipt.data.preservation; receipt.data.preservation.sha256 = sha256(canonicalJSON(payload)); receipt.data.commitRequest.preservationHash = receipt.data.preservation.sha256; await put(f.receiptFile, receipt);
  const r = await execute({ action: 'verify', options: { manifest: f.receiptFile, repo: f.repo }, context: context() }); assert.equal(exitFor(r), 2, canonicalJSON(r)); assert(r.diagnostics.some(d => d.code === 'preservation-incomplete')); assert.equal(r.data, null);
});

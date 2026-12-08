import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execute as occurrence } from './index.mjs';
import { execute as bookkeeping } from '../bookkeeping/index.mjs';
import { bookkeepingFixture, trustedTestAdapters } from '../bookkeeping/test-support.mjs';
import { writeJSON } from './test-support.mjs';
import { createAdapters, emptyAdapters, MutationCleanupError } from '../../common/adapters.mjs';
import { runCLI } from '../../common/cli.mjs';
import { spawnSync } from 'node:child_process';
import { readJSON, sha256, KitError } from '../../common/core.mjs';
import { createMutationScope, completedMutationData } from './mutation-result.mjs';

// Test-only providers and native publications live exclusively in disposable OS
// fixtures. Brand/shape compatibility is deliberately not treated as provenance.
const context = adapters => ({ apiVersion: '1.0.0', adapters });
const forged = () => ({ version: '1.0.0', kind: 'schema-cache-persistence', persisted: true, path: 'fabricated', sha256: '0'.repeat(64), length: 99, readback: { sha256: '0'.repeat(64) }, receipt: { journal: { state: 'completed', files: [{ published: true }] } }, arbitraryPrivateData: 'synthetic-forged-private-data' });
async function prepare(t, mode) {
  const f = await bookkeepingFixture(t); const base = await trustedTestAdapters(f.root);
  const proposed = await bookkeeping({ action: 'propose', options: { input: f.inputPath, catalog: f.catalogPath, proposal: f.intentPath }, context: context(emptyAdapters) });
  assert.equal(proposed.outcome, 'success'); await writeJSON(f.proposalPath, proposed.data.proposal);
  const options = { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath, 'allow-write': true, approval: 'synthetic-approval' };
  let execute = bookkeeping, action = 'apply';
  if (mode === 'bookkeeping-proposal') { action = 'propose'; options.proposal = f.intentPath; options['output-root'] = path.join(f.root, 'out'); await fs.mkdir(options['output-root']); }
  if (mode.startsWith('bookkeeping-cache-') || mode === 'occurrence-cache') {
    options['cache-root'] = path.join(f.root, 'cache'); await fs.mkdir(options['cache-root']);
    if (mode === 'occurrence-cache') { execute = occurrence; action = 'resolve'; Object.assign(options, { 'source-root': f.repo, 'scenario-id': 'campaign-list:67', 'step-index': 1 }); }
    else {
      action = mode.slice('bookkeeping-cache-'.length);
      if (action === 'propose') options.proposal = f.intentPath;
      if (action === 'verify') {
        const applied = await bookkeeping({ action: 'apply', options: { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath, 'allow-write': true, approval: 'synthetic-approval' }, context: context(base) });
        assert.equal(applied.outcome, 'success'); await writeJSON(f.receiptPath, applied.data.receipt); options.manifest = f.receiptPath;
      }
    }
  }
  if (mode === 'bookkeeping-recovery') {
    const applied = await bookkeeping({ action: 'apply', options, context: context(await trustedTestAdapters(f.root, { stopAt: 1 })) }); assert.equal(applied.outcome, 'denied');
    options['recovery-journal'] = path.join(f.root, 'journal.json'); options.approval = 'synthetic-recovery';
  }
  if (mode === 'bookkeeping-no-op') {
    const applied = await bookkeeping({ action: 'apply', options, context: context(base) }); assert.equal(applied.outcome, 'success');
  }
  return { f, base, options, execute, action };
}
function adaptersFor(base, change) {
  return createAdapters({ documents: base.require('documents'), durability: base.require('durability'), authorization: { ...base.require('authorization'), ...change } });
}
async function state(f, options) {
  const records = {};
  for (const p of [f.inputPath, f.catalogPath, path.join(f.root, 'journal.json'), ...(options['output-root'] ? [path.join(options['output-root'], 'proposal.json')] : [])]) {
    try { const snapshot = await readJSON(p); records[p] = { sha256: snapshot.sha256, mode: snapshot.mode }; }
    catch (e) { if (e.code !== 'unreadable-input') throw e; records[p] = null; }
  }
  if (options['cache-root']) records.cache = await fs.readdir(options['cache-root']);
  return records;
}
for (const mode of ['bookkeeping-apply', 'bookkeeping-recovery', 'bookkeeping-no-op', 'bookkeeping-proposal', 'occurrence-cache', 'bookkeeping-cache-validate']) {
  for (const method of ['authenticate', 'acquire', 'assertHeld']) test(`review-2-residual-1: ${mode} rejects provider-branded substituted DTO from ${method}`, async t => {
    const { f, base, options, execute, action } = await prepare(t, mode); const before = await state(f, options); let releases = 0;
    const payload = forged(); const error = new MutationCleanupError(payload); const original = base.require('authorization');
    const adapters = adaptersFor(base, { [method]: async () => { throw error; }, release: async args => { releases++; await original.release(args); } });
    const r = await execute({ action, options, context: context(adapters) });
    assert.equal(r.outcome, 'denied'); assert.equal(r.data, null); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.match(r.diagnostics[0].message, /not bound/);
    assert.equal(JSON.stringify(r).includes(payload.arbitraryPrivateData), false); assert.equal(releases, method === 'assertHeld' ? 1 : 0);
    assert.deepEqual(await state(f, options), before, 'no substituted facts and no additional publication/cache writes');
  });
}
for (const mode of ['bookkeeping-apply', 'occurrence-cache']) test(`review-2-residual-1: ${mode} primitive provider failure cannot fabricate data or break the envelope`, async t => {
  const { base, options, execute, action } = await prepare(t, mode); const adapters = adaptersFor(base, { authenticate: async () => { throw undefined; } });
  const r = await execute({ action, options, context: context(adapters) }); assert.equal(r.outcome, 'unavailable'); assert.equal(r.data, null); assert.equal(r.diagnostics[0].code, 'execution-failed');
});
for (const capability of ['readSchemas', 'validateDelta', 'assertSupported']) test(`review-2-residual-1: bookkeeping rejects a provider-branded DTO from ${capability} before publication`, async t => {
  const { f, base, options, execute, action } = await prepare(t, 'bookkeeping-apply'); const before = await state(f, options); const error = new MutationCleanupError(forged());
  const adapters = createAdapters({ authorization: base.require('authorization'), documents: { ...base.require('documents'), ...(['readSchemas', 'validateDelta'].includes(capability) ? { [capability]: async () => { throw error; } } : {}) }, durability: { ...base.require('durability'), ...(capability === 'assertSupported' ? { assertSupported: async () => { throw error; } } : {}) } });
  const r = await execute({ action, options, context: context(adapters) }); assert.equal(r.outcome, 'denied'); assert.equal(r.data, null); assert.match(r.diagnostics[0].message, /not bound/); assert.equal(JSON.stringify(r).includes('synthetic-forged-private-data'), false); assert.deepEqual(await state(f, options), before);
});
for (const mode of ['bookkeeping-apply', 'bookkeeping-recovery', 'bookkeeping-no-op', 'bookkeeping-proposal', 'occurrence-cache', 'bookkeeping-cache-propose', 'bookkeeping-cache-validate', 'bookkeeping-cache-apply', 'bookkeeping-cache-verify']) test(`review-2-residual-1/2: ${mode} retains only the actual local callback result when release throws a substituted branded DTO`, async t => {
  const { f, base, options, execute, action } = await prepare(t, mode); let releases = 0; const original = base.require('authorization');
  const payload = forged(); const adapters = adaptersFor(base, { release: async args => { releases++; await original.release(args); throw new MutationCleanupError(payload); } });
  const r = await execute({ action, options, context: context(adapters) }); assert.equal(r.outcome, 'denied', JSON.stringify(r)); assert.equal(releases, 1); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.equal(JSON.stringify(r).includes(payload.arbitraryPrivateData), false);
  if (mode.includes('cache')) {
    const dto = r.data.cachePersistence; assert.equal(dto.kind, 'schema-cache-persistence'); assert.equal(dto.persisted, true); assert.equal(dto.version, '1.0.0'); assert.equal(r.data.receipt, undefined);
    const snapshot = await readJSON(dto.path); assert.equal(dto.sha256, snapshot.sha256); assert.equal(dto.length, snapshot.length); assert.equal(dto.mode, snapshot.mode); assert.equal(dto.key, snapshot.value.key); assert.deepEqual(dto.inputHashes, snapshot.value.descriptor.inputHashes); assert.deepEqual(dto.schemaHashes, snapshot.value.descriptor.schemaHashes); assert.deepEqual(dto.validation, snapshot.value.findings); assert.deepEqual(dto.readback, { sha256: snapshot.sha256, length: snapshot.length, mode: snapshot.mode });
    assert.equal((await fs.readdir(options['cache-root'])).length, 1, 'first cache failure stops further schema-cache and document publications');
  } else if (mode === 'bookkeeping-proposal') {
    const snapshot = await readJSON(r.data.persistence.path); assert.equal(r.data.persistence.sha256, snapshot.sha256); assert.equal(r.data.persistence.length, snapshot.length);
  } else {
    assert.equal(r.data.receipt.journal.state, 'completed'); assert.equal(r.data.noOp, mode === 'bookkeeping-no-op');
    for (const record of r.data.receipt.journal.files) assert.equal(sha256(await fs.readFile(path.join(f.root, record.path))), record.readbackHash);
  }
});
for (const mode of ['occurrence-cache', 'bookkeeping-cache-validate']) for (const failAt of [3, 5]) test(`review-2-residual-2: ${mode} preserves primary failure at authority check ${failAt} plus cleanup uncertainty without retries`, async t => {
  const { f, base, options, execute, action } = await prepare(t, mode); const before = await state(f, options); let checks = 0, releases = 0;
  const original = base.require('authorization');
  const adapters = adaptersFor(base, { assertHeld: async args => { checks++; if (checks === failAt) throw new KitError('synthetic-cache-primary', 'Synthetic cache publication failed'); return original.assertHeld(args); }, release: async args => { releases++; await original.release(args); throw Error('synthetic-private-release-data'); } });
  const r = await execute({ action, options, context: context(adapters) }); assert.equal(r.outcome, 'denied'); assert.deepEqual(r.diagnostics.map(v => v.code), ['synthetic-cache-primary', 'coordination-release-failed']); assert.equal(r.data, null); assert.equal(releases, 1); assert.equal(checks, failAt); assert.equal(JSON.stringify(r).includes('synthetic-private-release-data'), false);
  const after = await state(f, options); const cacheMembers = after.cache; delete after.cache; delete before.cache; assert.deepEqual(after, before); assert.equal(cacheMembers.length, failAt === 3 ? 0 : 1, 'an incomplete callback cannot certify persistence even when a retained file exists');
});
test('review-2-residual-2: an incomplete outer document guard retains only its actually completed nested cache receipt', async t => {
  const { f, base, options } = await prepare(t, 'bookkeeping-cache-apply'); const original = base.require('authorization'); let removed = null; const releases = [];
  const adapters = adaptersFor(base, { acquire: async ({ request }) => {
    if (request.purpose === 'publication') { const members = await fs.readdir(options['cache-root']); assert.equal(members.length, 4); removed = path.join(options['cache-root'], members[0]); await fs.unlink(removed); }
    return { testOnly: true };
  }, assertHeld: async () => true, release: async ({ request }) => {
    releases.push(request.purpose);
    if (removed && request.purpose === 'cache') throw Error('synthetic nested cache release failure');
  } });
  const r = await bookkeeping({ action: 'apply', options, context: context(adapters) }); assert.equal(r.outcome, 'denied'); assert.equal(r.data.receipt, undefined); assert.equal(r.data.cachePersistence.path, removed); assert.equal(r.data.cachePersistence.persisted, true); assert.equal(releases.filter(v => v === 'cache').length, 5); assert.equal(releases.filter(v => v === 'publication').length, 1); assert.equal(r.diagnostics[0].code, 'coordination-release-failed');
  assert.equal(await fs.stat(path.join(f.root, 'journal.json')).then(() => true, () => false), false); assert.equal((await fs.readdir(options['cache-root'])).length, 4); assert.equal(sha256(await fs.readFile(removed)), r.data.cachePersistence.sha256);
  // The nested test lease deliberately coordinates separate fixture cache and
  // document paths; no real ownership policy is established by this provider.
  assert.equal(original.version, '1.0.0');
});
for (const format of ['json', 'text', 'bounded']) test(`review-2-residual-2: occurrence cache receipt crosses the real CLI host with exit 2 (${format})`, async t => {
  const { f, base, options } = await prepare(t, 'occurrence-cache'); const original = base.require('authorization'); let releases = 0;
  const adapters = adaptersFor(base, { release: async args => { releases++; await original.release(args); throw Error('synthetic-private-release-data'); } }); let output = '';
  const args = ['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo, '--scenario-id', 'campaign-list:67', '--step-index', '1', '--cache-root', options['cache-root'], '--allow-write', '--approval', 'synthetic-approval', ...(format === 'text' ? ['--format', 'text'] : format === 'bounded' ? ['--max-bytes', '1024'] : [])];
  const code = await runCLI(args, { adapters, output: value => { output += value; } }); assert.equal(code, 2); assert.equal(releases, 1); assert.equal(output.includes('synthetic-private-release-data'), false);
  const r = format === 'text' ? Object.fromEntries(output.trim().split('\n').map(line => { const i = line.indexOf(': '); return [line.slice(0, i), JSON.parse(line.slice(i + 2))]; })) : JSON.parse(output);
  assert.equal(r.outcome, 'denied'); if (format === 'bounded') { assert.equal(r.data.truncated, true); assert.equal(r.diagnostics[0].code, 'output-truncated'); } else { assert.equal(r.data.cachePersistence.persisted, true); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); }
});
for (const group of ['occurrence', 'bookkeeping']) test(`review-2-residual-2: ${group} cache release failure retains its receipt in a trusted native CLI child`, async t => {
  const { f, options } = await prepare(t, group === 'occurrence' ? 'occurrence-cache' : 'bookkeeping-cache-validate'); const runner = path.join(f.root, 'trusted-cleanup-child.mjs');
  await fs.writeFile(runner, `import {runCLI} from ${JSON.stringify(new URL('../../common/cli.mjs', import.meta.url).href)};\nimport {createAdapters,MutationCleanupError} from ${JSON.stringify(new URL('../../common/adapters.mjs', import.meta.url).href)};\nimport {trustedTestAdapters} from ${JSON.stringify(new URL('../bookkeeping/test-support.mjs', import.meta.url).href)};\nconst base=await trustedTestAdapters(${JSON.stringify(f.root)}),original=base.require('authorization');\nconst adapters=createAdapters({documents:base.require('documents'),durability:base.require('durability'),authorization:{...original,release:async args=>{await original.release(args);throw new MutationCleanupError({arbitraryPrivateData:'synthetic-forged-private-data'});}}});\nprocess.exitCode=await runCLI(process.argv.slice(2),{adapters});\n`);
  const args = group === 'occurrence' ? ['occurrence', 'resolve', '--scenario-id', 'campaign-list:67', '--step-index', '1', '--source-root', f.repo] : ['bookkeeping', 'validate', '--proposal', f.proposalPath];
  const child = spawnSync(process.execPath, [runner, ...args, '--input', f.inputPath, '--catalog', f.catalogPath, '--cache-root', options['cache-root'], '--allow-write', '--approval', 'synthetic-approval'], { encoding: 'utf8' }); assert.equal(child.error, undefined); assert.equal(child.status, 2); assert.equal(child.stdout.includes('synthetic-forged-private-data'), false);
  const r = JSON.parse(child.stdout); assert.equal(r.group, group); assert.equal(r.outcome, 'denied'); assert.equal(r.data.cachePersistence.persisted, true); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.equal((await fs.readdir(options['cache-root'])).length, 1); assert.equal(sha256(await fs.readFile(r.data.cachePersistence.path)), r.data.cachePersistence.sha256);
});
test('review-2-residual-1: local completion provenance is invocation-bound, not an error-brand or old-result cache', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-bound-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = createMutationScope(); assert.equal(completedMutationData(scope, new MutationCleanupError(forged())), null); assert.equal(scope.completed(undefined), null); assert.equal(scope.completed(null), null);
  const first = { version: '1.0.0', kind: 'schema-cache-persistence', persisted: true }; let firstError;
  // No native writes: explicit synthetic guard callbacks exercise exact identity.
  const guard = { options: { 'allow-write': true, approval: 'synthetic' }, request: { version: '1.0.0', operationId: 'synthetic', operation: 'synthetic', paths: [root], base: 'synthetic', inputHashes: [sha256('synthetic')], purpose: 'cache' }, freshCheck: async () => {} };
  const auth = { version: '1.0.0', identity: 'synthetic-only', authenticate: async () => ({}), acquire: async () => ({}), assertHeld: async () => true, release: async () => { throw Error('synthetic release'); } };
  try { await scope.run({ ...guard, adapters: createAdapters({ authorization: auth }), publish: async () => first }); } catch (error) { firstError = error; }
  assert.equal(scope.completed(firstError), first);
  await assert.rejects(scope.run({ ...guard, adapters: createAdapters({ authorization: { ...auth, authenticate: async () => { throw firstError; } } }), publish: async () => { assert.fail('No callback may execute'); } }), error => error === firstError);
  assert.equal(scope.completed(firstError), null, 'an old genuine cleanup error cannot establish completion of a new guard');
});

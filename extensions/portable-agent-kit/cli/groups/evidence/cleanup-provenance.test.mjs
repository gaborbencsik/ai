// Disposable, test-only providers. No production authority or general receipt-branding API.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { execute as evidenceExecute } from './index.mjs';
import { execute as runtimeExecute } from '../runtime/index.mjs';
import { execute as metricsExecute } from '../metrics/index.mjs';
import { publishDirectory, schemaCheck, resultOf } from './io.mjs';
import { createAdapters, MutationCleanupError } from '../../common/adapters.mjs';
import { createManifest } from '../../common/manifests.mjs';
import { canonicalJSON, sha256, render, exitFor, fail } from '../../common/core.mjs';
import { fixture, json, evidenceFixture, authority, runtimeProvider, context } from './test-fixtures.mjs';

async function setup(t, group) {
  const root = await fixture(t); let options; let execute; const extras = {};
  if (group === 'evidence') {
    const f = await evidenceFixture(root); execute = evidenceExecute;
    options = { manifest: f.input, 'source-root': f.sourceRoot, 'output-root': f.output };
  } else if (group === 'runtime') {
    execute = runtimeExecute; const runtime = path.join(root, 'runtime'); await fs.mkdir(runtime);
    const bytes = Buffer.from('export const fixture = true;\n'); await fs.writeFile(path.join(runtime, 'loader.mjs'), bytes);
    const manifest = createManifest('runtime', { sources: [{ identity: 'synthetic-runtime', sha256: sha256(bytes), kind: 'synthetic' }], artifacts: [{ path: 'loader.mjs', sha256: sha256(bytes), length: bytes.length, mode: '100644', role: 'runtime', sourceIdentity: 'synthetic-runtime' }], data: { adapter: 'local-runtime-v1', nodeMajor: 24, capturedNode: 'v24.14.1', base: 'a'.repeat(40), specforge: 'b'.repeat(40), directories: [], modules: ['loader.mjs'], coverage: 'partial', reuse: [], references: [], requestedProof: 'hash', buildReceipt: null } });
    options = { manifest: await json(root, 'runtime.json', manifest), 'runtime-root': runtime, 'output-root': path.join(root, 'attestation') }; extras.runtime = runtimeProvider();
  } else {
    execute = metricsExecute; const input = path.join(root, 'session.jsonl');
    await fs.writeFile(input, [{ type: 'session', version: 3, id: 'synthetic-session', timestamp: '2020-01-01T00:00:00.000Z', cwd: '/synthetic-only' }, { type: 'message', id: 'a', parentId: null, timestamp: '2020-01-01T00:00:01.000Z', message: { role: 'assistant', content: [], timestamp: 1577836801000 } }].map(canonicalJSON).join('\n') + '\n');
    options = { input, 'output-root': path.join(root, 'metrics-report') };
  }
  options = { ...options, 'allow-write': true, approval: 'fixture-approval' };
  const action = group === 'evidence' ? 'pack' : group === 'runtime' ? 'attest' : 'extract';
  const cache = path.join(root, 'cache');
  return { root, group, action, options, extras, cache, execute, async run(authorization, persistence = 'publication') { return execute({ action, options: { ...options, ...(persistence === 'cache' ? { 'cache-root': cache } : {}) }, context: context(createAdapters({ authorization, ...extras })) }); } };
}
function fakeDTO(f, persistence) {
  return persistence === 'publication'
    ? { root: f.options['output-root'], requestHash: 'f'.repeat(64), published: true, verified: true }
    : { cacheRoot: f.cache, cacheFile: path.join(f.cache, 'f'.repeat(64) + '.json'), key: 'f'.repeat(64), sha256: 'a'.repeat(64), persisted: true, verified: true };
}

for (const group of ['evidence', 'runtime', 'metrics']) {
  for (const persistence of ['publication', 'cache']) {
    for (const method of ['authenticate', 'assertHeld']) {
      test(`all-mutation-guards [second review #1 ${group} ${persistence} forged cleanup at ${method}]`, async t => {
        const f = await setup(t, group); const base = authority(f.root); const calls = { authenticate: 0, assertHeld: 0, release: 0 };
        // A substituted clone has every accepted DTO field, but no local callback completion.
        const substituted = { ...fakeDTO(f, persistence) }; const authorization = { ...base };
        for (const name of ['authenticate', 'assertHeld', 'release']) authorization[name] = async args => { calls[name]++; if (name === method) throw new MutationCleanupError(substituted); return base[name](args); };
        const before = (await fs.readdir(f.root, { recursive: true })).sort();
        const r = await f.run(authorization, persistence); assert.equal(r.outcome, 'denied'); assert.equal(exitFor(r), 2); assert.equal(r.data, null); assert.equal(r.diagnostics[0].code, 'coordination-release-failed');
        await assert.rejects(fs.stat(f.options['output-root'])); await assert.rejects(fs.stat(f.cache)); assert.deepEqual((await fs.readdir(f.root, { recursive: true })).sort(), before);
        assert.equal(calls.authenticate, 1); assert.equal(calls.assertHeld, method === 'authenticate' ? 0 : 1); assert.equal(calls.release, method === 'authenticate' ? 0 : 1);
      });
    }
    test(`all-mutation-guards [second review #1 ${group} ${persistence} actual callback survives failed release]`, async t => {
      const f = await setup(t, group); const base = authority(f.root); let releases = 0;
      const authorization = { ...base, async release(args) { releases++; await base.release(args); throw new MutationCleanupError({ ...fakeDTO(f, persistence) }); } };
      const r = await f.run(authorization, persistence); assert.equal(exitFor(r), 2); assert.equal(r.outcome, 'denied'); assert.equal(releases, 1); assert.equal(r.diagnostics[0].code, 'coordination-release-failed');
      if (persistence === 'publication') {
        assert.equal(r.data.publication.root, f.options['output-root']); assert.equal(r.data.publication.published, true); assert.equal(r.data.publication.verified, true); assert.notEqual(r.data.publication.requestHash, 'f'.repeat(64)); assert.ok((await fs.readdir(f.options['output-root'])).length);
      } else {
        assert.equal(r.data.cachePersistence.persisted, true); assert.equal(r.data.cachePersistence.verified, true); assert.notEqual(r.data.cachePersistence.key, 'f'.repeat(64)); assert.equal(r.data.cachePersistence.sha256, sha256(await fs.readFile(r.data.cachePersistence.cacheFile))); assert.deepEqual(await fs.readdir(f.cache), [r.data.cachePersistence.key + '.json']); await assert.rejects(fs.stat(f.options['output-root']));
      }
      assert.ok(!render(r).includes('PRIVATE_RELEASE_SENTINEL'));
    });
  }
  test(`all-mutation-guards [second review #1 ${group} primary failure retains cleanup diagnostic]`, async t => {
    const f = await setup(t, group); const base = authority(f.root); let releases = 0; const authorization = { ...base, async release(args) { releases++; await base.release(args); throw new Error('PRIVATE_RELEASE_SENTINEL'); } };
    const r = await resultOf(group, f.action, () => publishDirectory({ group, action: f.action, options: f.options, adapters: createAdapters({ authorization }), sources: [{ sha256: sha256('synthetic') }], protectedPaths: [], files: [], base: sha256('synthetic'), freshCheck: async () => fail('fixture-primary', 'Safe primary fixture diagnostic', 1) }));
    assert.equal(exitFor(r), 2); assert.deepEqual(r.diagnostics.map(d => d.code), ['fixture-primary', 'coordination-release-failed']); assert.equal(r.data, null); assert.equal(releases, 1); await assert.rejects(fs.stat(f.options['output-root'])); assert.ok(!render(r).includes('PRIVATE_RELEASE_SENTINEL')); assert.ok(!render(r, { format: 'text' }).includes('PRIVATE_RELEASE_SENTINEL'));
  });
}

for (const persistence of ['publication', 'cache']) {
  test(`all-mutation-guards [second review #1 ${persistence} substituted result after actual callback is not accepted]`, async t => {
    const root = await fixture(t); const base = authority(root); const adapters = createAdapters({ authorization: { ...base, async release(args) { await base.release(args); throw new Error('PRIVATE_RELEASE_SENTINEL'); } } });
    const output = path.join(root, 'output'); const schema = await json(root, 'schema.json', { type: 'string' }); const cache = path.join(root, 'cache'); let captured;
    const r = await resultOf('evidence', 'pack', async () => {
      try {
        if (persistence === 'publication') await publishDirectory({ group: 'evidence', action: 'pack', options: { 'output-root': output, 'allow-write': true, approval: 'fixture-approval' }, adapters, sources: [{ sha256: sha256('source') }], protectedPaths: [], files: [{ path: 'report.txt', bytes: Buffer.from('fixture\n'), mode: '100644' }], base: sha256('source'), freshCheck: async () => {} });
        else await schemaCheck('source', schema, { options: { 'cache-root': cache, 'allow-write': true, approval: 'fixture-approval' }, adapters, inputHashes: [sha256('source')] });
      } catch (error) { captured = error.completedResult; assert.ok(Object.isFrozen(captured)); throw new MutationCleanupError({ ...captured }); }
    });
    assert.equal(r.data, null); assert.equal(exitFor(r), 2); assert.ok(captured);
    if (persistence === 'publication') assert.equal(await fs.readFile(path.join(output, 'report.txt'), 'utf8'), 'fixture\n'); else assert.equal(sha256(await fs.readFile(captured.cacheFile)), captured.sha256);
  });
}

test('all-mutation-guards [second review #1 foreign invocation cannot replay or consume pending real completion]', async t => {
  const root = await fixture(t); const base = authority(root); const output = path.join(root, 'actual-output'); const otherOutput = path.join(root, 'not-published'); let share; let finish;
  const exposed = new Promise(resolve => { share = resolve; }); const foreignDone = new Promise(resolve => { finish = resolve; });
  const actual = resultOf('evidence', 'pack', async () => {
    try { await publishDirectory({ group: 'evidence', action: 'pack', options: { 'output-root': output, 'allow-write': true, approval: 'fixture-approval' }, adapters: createAdapters({ authorization: { ...base, async release(args) { await base.release(args); throw new Error('PRIVATE_RELEASE_SENTINEL'); } } }), sources: [{ sha256: sha256('source') }], protectedPaths: [], files: [{ path: 'report.txt', bytes: Buffer.from('fixture\n'), mode: '100644' }], base: sha256('source'), freshCheck: async () => {} }); }
    catch (error) { share(error); await foreignDone; throw error; }
  });
  const foreign = resultOf('metrics', 'extract', async () => {
    const error = await exposed;
    try { return await publishDirectory({ group: 'metrics', action: 'extract', options: { 'output-root': otherOutput, 'allow-write': true, approval: 'fixture-approval' }, adapters: createAdapters({ authorization: { ...authority(root), async authenticate() { throw error; } } }), sources: [{ sha256: sha256('source') }], protectedPaths: [], files: [], base: sha256('source'), freshCheck: async () => {} }); }
    finally { finish(); }
  });
  const [original, replay] = await Promise.all([actual, foreign]); assert.equal(original.data.publication.published, true); assert.equal(original.data.publication.verified, true); assert.equal(replay.data, null); assert.equal(exitFor(original), 2); assert.equal(exitFor(replay), 2); await assert.rejects(fs.stat(otherOutput));
});

test('all-mutation-guards [second review #1 uncompleted resultOf body cannot brand arbitrary data]', async () => {
  for (const completed of [{ root: '/not-published', requestHash: 'f'.repeat(64), published: true, verified: true }, { raw: 'PRIVATE_RESULT_SENTINEL' }]) {
    const r = await resultOf('runtime', 'attest', async () => { const error = new MutationCleanupError(completed); error.message = 'PRIVATE_RESULT_SENTINEL'; error.code = 'PRIVATE_RESULT_SENTINEL'; throw error; }); assert.equal(r.data, null); assert.equal(exitFor(r), 2); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.ok(!render(r).includes('PRIVATE_RESULT_SENTINEL'));
  }
});

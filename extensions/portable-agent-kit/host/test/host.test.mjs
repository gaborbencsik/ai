import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createTUIAuthorization, createGitPolicyAdapter, qualifyDurability, createHostPolicy } from '../index.mjs';
import { createExclusiveCoordinator } from '../lease.mjs';
import { createAdapters, withMutation, MutationCleanupError, mutationCleanupDiagnostic } from '../../cli/common/adapters.mjs';

async function fixture(t, changes = {}) {
  const root = await fs.mkdtemp('/private/tmp/agentkit-host-test-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'data'), locks = path.join(root, 'locks');
  await fs.mkdir(data, { mode: 0o700 }); await fs.mkdir(locks, { mode: 0o700 });
  const controller = new AbortController(); let session = 'synthetic-session', calls = 0, prompt;
  const ctx = { mode: 'tui', hasUI: true, signal: controller.signal, sessionManager: { getSessionId: () => session }, ui: { confirm: async (title, message, options) => { calls++; prompt = { title, message, options }; return true; } } };
  const policy = { operations: ['bookkeeping.propose', 'delivery.commit', 'host.durability.qualify'], roots: [data], lockRoot: locks, ttlMs: 10000, promptTimeoutMs: 1000, ...changes };
  const request = { version: '1.0.0', operationId: 'fixture', operation: 'bookkeeping.propose', paths: [path.join(data, 'out')], base: 'a'.repeat(40), inputHashes: ['b'.repeat(64)], purpose: 'persistence' };
  // Deliberately synthetic gateway. This does NOT qualify the actual Pi host.
  const gateway = { assertHumanTUI: async ({ ctx: actual, sessionId }) => actual === ctx && sessionId === session };
  const binding = await createTUIAuthorization({ policy, ctx, gateway });
  return { root, data, locks, ctx, policy, request, gateway, controller, binding, get calls() { return calls; }, get prompt() { return prompt; }, switchSession() { session = 'other'; } };
}
const authenticate = f => f.binding.authorization.authenticate({ locator: 'human-tui', request: f.request });
async function acquire(f) { const approval = await authenticate(f); const lease = await f.binding.authorization.acquire({ request: f.request, approval }); return { approval, lease }; }
const run = (f, publish, freshCheck = async () => {}) => withMutation({ options: { 'allow-write': true, approval: 'human-tui' }, request: f.request, adapters: createAdapters({ authorization: f.binding.authorization }), freshCheck, publish });

for (const mode of ['rpc', 'print', 'json', 'unknown']) test(`denies ${mode} despite confirm=true`, async t => {
  const f = await fixture(t); f.ctx.mode = mode; await assert.rejects(authenticate(f), { code: 'host-human-unavailable' }); assert.equal(f.calls, 0); assert.deepEqual(await fs.readdir(f.locks), []);
});
test('default denies apparent TUI without reviewed gateway', async t => {
  const f = await fixture(t); const binding = await createTUIAuthorization({ policy: f.policy, ctx: f.ctx });
  await assert.rejects(binding.authorization.authenticate({ locator: 'human-tui', request: f.request }), { code: 'host-human-unavailable' }); assert.equal(f.calls, 0);
});
for (const confirmed of [false, 'true', { confirmed: true }, undefined]) test(`only actual boolean yes accepted: ${JSON.stringify(confirmed)}`, async t => {
  const f = await fixture(t); f.ctx.ui.confirm = async () => confirmed; await assert.rejects(authenticate(f), { code: 'host-approval-denied' });
});
test('hasUI false and gateway refusal deny', async t => {
  const f = await fixture(t); f.ctx.hasUI = false; await assert.rejects(authenticate(f)); f.ctx.hasUI = true; f.gateway.assertHumanTUI = async () => false; await assert.rejects(authenticate(f));
});
test('approval locator is never approval JSON/string authority', async t => {
  const f = await fixture(t); await assert.rejects(f.binding.authorization.authenticate({ locator: '{"approved":true}', request: f.request }));
  await assert.rejects(f.binding.authorization.acquire({ approval: { approved: true }, request: f.request })); assert.equal(f.calls, 0);
});
test('exact prompt includes session/digest/base/hashes/purpose/paths AND lock mutations', async t => {
  const f = await fixture(t); const token = await authenticate(f); const shown = JSON.parse(f.prompt.message);
  assert.deepEqual(shown.request, f.request); assert.equal(shown.sessionId, 'synthetic-session'); assert.match(shown.requestDigest, /^[a-f0-9]{64}$/); assert.equal(shown.coordination.root, f.locks); assert.equal(shown.coordination.ownReleaseOnly, true); assert.equal(shown.coordination.staleCleanup, false);
  assert(Object.isFrozen(token)); assert.equal(JSON.stringify(token), '{}');
});
test('changed request during prompt, session replacement and replay are denied', async t => {
  const f = await fixture(t); f.ctx.ui.confirm = async () => { f.request.base = 'c'.repeat(40); return true; }; await assert.rejects(authenticate(f), { code: 'host-approval-denied' });
  f.ctx.ui.confirm = async () => true; const approval = await authenticate(f); f.switchSession(); await assert.rejects(f.binding.authorization.acquire({ request: f.request, approval }), { code: 'host-human-unavailable' });
});
test('request fields bind opaque token; no path/base/hash/purpose/operation replay', async t => {
  const f = await fixture(t); const approval = await authenticate(f);
  for (const change of [{ base: 'd'.repeat(40) }, { paths: [path.join(f.data, 'different')] }, { inputHashes: [] }, { purpose: 'publication' }, { operationId: 'different' }, { operation: 'delivery.commit', purpose: 'publication' }]) await assert.rejects(f.binding.authorization.acquire({ approval, request: { ...f.request, ...change } }));
  const lease = await f.binding.authorization.acquire({ approval, request: f.request }); await f.binding.authorization.release({ lease, request: f.request });
  await assert.rejects(f.binding.authorization.acquire({ approval, request: f.request }), { code: 'host-approval-denied' });
});
test('concurrent token consumption permits at most one acquisition', async t => {
  const f = await fixture(t); const approval = await authenticate(f);
  const results = await Promise.allSettled([0, 1].map(() => f.binding.authorization.acquire({ approval, request: f.request })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const lease = results.find(r => r.status === 'fulfilled').value; await f.binding.authorization.release({ lease, request: f.request });
});
test('controlled monotonic expiry: exact token/held-lease boundaries deny publication and permit own release', async t => {
  // Mock the actual shared Node clock only inside this sequential test process.
  // Production uses unchanged performance.now(); real filesystem awaits cannot
  // accidentally spend this fixture's 20ms lifetime before explicit advances.
  const originalNow = performance.now; let now = 1000;
  const clock = t.mock.method(performance, 'now', () => now);
  let f, held;
  try {
    f = await fixture(t, { ttlMs: 20 });
    const expiredApproval = await authenticate(f), liveApproval = await authenticate(f);
    now = 1019; // Both were minted at 1000: deadline-1 remains authorized.
    held = { approval: liveApproval, lease: await f.binding.authorization.acquire({ approval: liveApproval, request: f.request }) };
    assert.equal(await f.binding.authorization.assertHeld({ ...held, request: f.request }), true);
    { const owned = held; held = undefined; await f.binding.authorization.release({ lease: owned.lease, request: f.request }); }
    now = 1020; // Exact deadline, not merely some delayed wall-clock instant.
    await assert.rejects(f.binding.authorization.acquire({ approval: expiredApproval, request: f.request }), { code: 'host-approval-denied' });
    assert.deepEqual(await fs.readdir(f.locks), []);

    now = 2000; held = await acquire(f); // Freeze through the whole acquisition.
    now = 2019; assert.deepEqual(await f.binding.assertLease(held.lease), f.request);
    now = 2020;
    await assert.rejects(f.binding.authorization.assertHeld({ ...held, request: f.request }), { code: 'host-approval-denied' });
    await assert.rejects(f.binding.assertLease(held.lease), { code: 'host-approval-denied' });
    { const owned = held; held = undefined; await f.binding.authorization.release({ lease: owned.lease, request: f.request }); }
    assert.deepEqual(await fs.readdir(f.locks), []);

    // Existing core must deny publication when an already-acquired lease
    // reaches the exact deadline at its deterministic fresh-check boundary.
    now = 3000; let published = false, freshChecks = 0;
    await assert.rejects(run(f, async () => { published = true; }, async () => { freshChecks++; now = 3020; }), { code: 'host-approval-denied' });
    assert.equal(freshChecks, 1); assert.equal(published, false);
    assert.deepEqual(await fs.readdir(f.locks), []); // Core's own release worked.
    await assert.rejects(fs.stat(f.request.paths[0]), { code: 'ENOENT' });
  } finally {
    try { if (held) await f.binding.authorization.release({ lease: held.lease, request: f.request }); }
    finally { clock.mock.restore(); assert.equal(performance.now, originalNow); }
  }
});
test('timeout and cancellation settle even a noncooperative UI, late yes gives no token', async t => {
  const f = await fixture(t, { promptTimeoutMs: 20 }); let resolve; f.ctx.ui.confirm = () => new Promise(r => { resolve = r; }); await assert.rejects(authenticate(f), { code: 'host-approval-denied' }); resolve(true); assert.deepEqual(await fs.readdir(f.locks), []);
  f.policy.promptTimeoutMs = 1000; const next = authenticate(f); await delay(2); f.controller.abort(); await assert.rejects(next); assert.deepEqual(await fs.readdir(f.locks), []);
});
test('terminal proxy stop prevents prompts/lease callbacks, without fake harness proof', async t => {
  const f = await fixture(t); const held = await acquire(f); const result = f.binding.acceptRestriction({ status: 402 }); assert.equal(result.stopped, true); assert.equal(result.authority, 'unverified');
  await assert.rejects(f.binding.authorization.assertHeld({ ...held, request: f.request }), { code: 'host-stopped' }); await assert.rejects(authenticate(f), { code: 'host-stopped' }); await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
test('unknown roots, data symlinks, lock overlap and operation are denied pre-prompt', async t => {
  const f = await fixture(t); await fs.symlink(f.data, path.join(f.data, 'alias'));
  for (const request of [{ ...f.request, paths: ['/private/tmp/not-approved'] }, { ...f.request, paths: [path.join(f.data, 'alias', 'out')] }, { ...f.request, paths: [f.locks] }, { ...f.request, operation: 'arbitrary.run' }]) await assert.rejects(f.binding.authorization.authenticate({ locator: 'human-tui', request }));
  assert.equal(f.calls, 0); await assert.rejects(createHostPolicy({ ...f.policy, roots: ['/'] }));
});
test('exclusive lease cannot steal stale record or release foreign/replaced ownership', async t => {
  const f = await fixture(t); const held = await acquire(f); await assert.rejects(f.binding.authorization.release({ lease: {}, request: f.request }));
  await fs.writeFile(path.join(f.locks, 'exclusive.lock'), 'foreign record'); await assert.rejects(f.binding.authorization.assertHeld({ ...held, request: f.request })); await assert.rejects(f.binding.authorization.release({ lease: held.lease, request: f.request }));
  assert.equal(await fs.readFile(path.join(f.locks, 'exclusive.lock'), 'utf8'), 'foreign record'); await assert.rejects(acquire(f), { code: 'EEXIST' });
});
test('private canonical lock-root ownership/mode is mandatory', async t => {
  const f = await fixture(t); await fs.chmod(f.locks, 0o755); await assert.rejects(createExclusiveCoordinator(f.locks), { code: 'host-lock-root-denied' });
});
test('cross-process exclusive creation refuses peer without retries or stale cleanup', async t => {
  const f = await fixture(t); const held = await acquire(f);
  const module = new URL('../lease.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import {createExclusiveCoordinator} from ${JSON.stringify(module)}; const c=await createExclusiveCoordinator(${JSON.stringify(f.locks)}); try{await c.acquire({sessionId:'peer',digest:'peer',expiresAt:0});process.exitCode=9;}catch(e){process.stdout.write(e.code);}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', b => out += b); const exit = await new Promise(resolve => child.on('close', resolve)); assert.equal(exit, 0); assert.equal(out, 'EEXIST'); await f.binding.authorization.assertHeld({ ...held, request: f.request }); await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
test('mutation continuously checks lease; exact frozen receipt survives own release failure', async t => {
  const f = await fixture(t); const receipt = Object.freeze({ published: true, verified: true });
  await assert.rejects(run(f, async ({ assertHeld }) => { await assertHeld(); await fs.writeFile(f.request.paths[0], 'actual fixture publication'); await assertHeld(); await fs.writeFile(path.join(f.locks, 'exclusive.lock'), 'foreign'); return receipt; }), e => e instanceof MutationCleanupError && e.completedResult === receipt);
  assert.equal(await fs.readFile(f.request.paths[0], 'utf8'), 'actual fixture publication');
});
test('lost lease prevents callback and frozen primary failure retained after publication', async t => {
  const f = await fixture(t); let called = false;
  await assert.rejects(run(f, () => { called = true; }, async () => f.binding.stop())); assert.equal(called, false); assert.deepEqual(await fs.readdir(f.locks), []);
  const next = await fixture(t); const primary = Object.freeze(new Error('synthetic primary'));
  await assert.rejects(run(next, async ({ assertHeld }) => { await assertHeld(); await fs.writeFile(next.request.paths[0], 'actual'); await fs.writeFile(path.join(next.locks, 'exclusive.lock'), 'foreign'); throw primary; }), e => e === primary && mutationCleanupDiagnostic(e)?.code === 'coordination-release-failed'); assert.equal(await fs.readFile(next.request.paths[0], 'utf8'), 'actual');
});

function gitPolicy() { const person = { name: 'Synthetic Fixture', email: 'fixture@example.invalid', date: '1700000000 +0000' }; return { version: '1.0.0', ref: 'refs/heads/fixture', author: person, committer: person, hooks: 'none', signing: 'none', objectWrites: true, refUpdate: 'expected-old-head', worktreeWrites: false }; }
function commitRequest(f) { return { version: '1.0.0', operationId: f.request.operationId, ref: 'refs/heads/fixture', expectedOldHead: f.request.base, expectedParent: f.request.base, expectedTree: 'e'.repeat(40), newCommit: 'f'.repeat(40), paths: ['one', 'two'], preservationHash: '0'.repeat(64) }; }
async function gitFixture(t) {
  const f = await fixture(t); f.request.operation = 'delivery.commit'; f.request.purpose = 'publication'; f.request.paths = [f.data];
  let reads = 0; const adapter = await createGitPolicyAdapter({ binding: f.binding, policies: [{ repo: f.data, expectedOldHead: f.request.base, policy: gitPolicy() }], readOnlyReconcile: async () => { reads++; return Object.freeze({ actual: true }); } });
  return { f, adapter, request: commitRequest(f), get reads() { return reads; } };
}
test('Git adapter awaits one group-owned callback and returns exact frozen proof/readback', async t => {
  const g = await gitFixture(t), { f, adapter, request } = g; const held = await acquire(f); let calls = 0; const proof = Object.freeze({ ref: request.ref, expectedOldHead: request.expectedOldHead, newCommit: request.newCommit, published: true });
  assert.equal((await adapter.validatePolicy({ repo: f.data, request: f.request })).signing, 'none');
  assert.equal(await adapter.compareAndSwap({ repo: f.data, request, lease: held.lease, publish: async () => { calls++; await delay(5); return proof; } }), proof); assert.equal(calls, 1);
  assert.deepEqual(await adapter.reconcile({ repo: f.data, request }), { actual: true }); assert.equal(g.reads, 1);
  await assert.rejects(adapter.compareAndSwap({ repo: f.data, request, lease: held.lease, publish: () => proof })); await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
for (const change of [{ hooks: 'default' }, { signing: 'required' }, { worktreeWrites: true }, { ref: 'refs/heads/../bad' }, { committer: { name: '', email: 'x', date: '0 +0000' } }]) test(`unsupported Git policy fails without bypass: ${Object.keys(change)}`, async t => {
  const f = await fixture(t); await assert.rejects(createGitPolicyAdapter({ binding: f.binding, policies: [{ repo: f.data, expectedOldHead: f.request.base, policy: { ...gitPolicy(), ...change } }], readOnlyReconcile: async () => null }));
});
test('Git denies wrong expected HEAD/ref, fabricated proof, unknown lease and absent reconciler', async t => {
  const { f, adapter, request } = await gitFixture(t); const held = await acquire(f); let calls = 0; const publish = () => { calls++; return {}; };
  for (const changed of [{ ...request, ref: 'refs/heads/other' }, { ...request, expectedOldHead: '1'.repeat(40), expectedParent: '1'.repeat(40) }]) await assert.rejects(adapter.compareAndSwap({ repo: f.data, request: changed, lease: held.lease, publish }));
  await assert.rejects(adapter.compareAndSwap({ repo: f.data, request, lease: {}, publish })); assert.equal(calls, 0);
  await assert.rejects(adapter.compareAndSwap({ repo: f.data, request, lease: held.lease, publish })); assert.equal(calls, 1);
  await assert.rejects(createGitPolicyAdapter({ binding: f.binding, policies: [] })); await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
test('Git callback throws after actual synthetic publication: no republish or fabricated receipt', async t => {
  const { f, adapter, request } = await gitFixture(t); const held = await acquire(f); let actual = false, calls = 0; const error = Object.freeze(new Error('after publication'));
  await assert.rejects(adapter.compareAndSwap({ repo: f.data, request, lease: held.lease, publish: async () => { calls++; actual = true; throw error; } }), e => e === error);
  await assert.rejects(adapter.compareAndSwap({ repo: f.data, request, lease: held.lease, publish: () => { calls++; } })); assert.equal(actual, true); assert.equal(calls, 1); await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
test('root-local durability uses owned disposable fsync fixture; unknown fs/root/lease deny', async t => {
  const f = await fixture(t); f.request.operation = 'host.durability.qualify'; f.request.paths = [f.data]; const held = await acquire(f); const type = (await fs.statfs(f.data)).type;
  await assert.rejects(qualifyDurability({ binding: f.binding, lease: held.lease, root: f.data, filesystemTypes: [] }));
  await assert.rejects(qualifyDurability({ binding: f.binding, lease: {}, root: f.data, filesystemTypes: [type] }));
  const provider = await qualifyDurability({ binding: f.binding, lease: held.lease, root: f.data, filesystemTypes: [type] }); assert.deepEqual(await fs.readdir(f.data), []);
  assert.equal(await provider.assertSupported({ paths: [path.join(f.data, 'future')] }), true); assert.equal(await provider.assertSupported({ paths: ['/private/tmp/outside'] }), false);
  await f.binding.authorization.release({ lease: held.lease, request: f.request });
});
test('library export is inert and missing documents/harness/build/ancestry never synthesized', async t => {
  const f = await fixture(t); const adapters = createAdapters({ authorization: f.binding.authorization });
  for (const name of ['documents', 'durability', 'gitPublication', 'harness', 'runtime', 'resolver', 'sensitive', 'snapshots']) { assert.equal(adapters.has(name), false); assert.throws(() => adapters.require(name), { code: 'unavailable-adapter' }); }
  assert.equal(f.calls, 0); assert.deepEqual(await fs.readdir(f.locks), []);
});

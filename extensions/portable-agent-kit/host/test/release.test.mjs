// Deterministic syscall barriers in this test file's isolated Node test process.
// No production injection hook, timer/sleep scheduling or privileged mutation.
import test from 'node:test';
import assert from 'node:assert/strict';
import io, * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createExclusiveCoordinator } from '../lease.mjs';
import { createTUIAuthorization } from '../tui.mjs';
import { createAdapters, withMutation, MutationCleanupError, mutationCleanupDiagnostic } from '../../cli/common/adapters.mjs';

function barrier() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function restore(t) { t.mock.restoreAll(); syncBuiltinESMExports(); }
async function fixture(t, kind) {
  const root = await fs.mkdtemp('/private/tmp/agentkit-host-release-'); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const locks = path.join(root, 'locks'), data = path.join(root, 'data'); await fs.mkdir(locks, { mode: 0o700 }); await fs.mkdir(data, { mode: 0o700 });
  const file = path.join(locks, 'exclusive.lock');
  const request = { version: '1.0.0', operationId: 'synthetic-release', operation: 'bookkeeping.propose', paths: [path.join(data, 'out')], base: 'synthetic-base', inputHashes: [], purpose: 'persistence' };
  async function owner() {
    if (kind === 'coordinator') {
      const coordinator = await createExclusiveCoordinator(locks);
      return { acquire: () => coordinator.acquire({ sessionId: 'synthetic-session', digest: 'synthetic-digest', expiresAt: 0 }), release: lease => coordinator.release(lease), assertHeld: lease => coordinator.assertHeld(lease) };
    }
    const ctx = { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => 'synthetic-session' }, ui: { confirm: async () => true } };
    const binding = await createTUIAuthorization({ ctx, gateway: { assertHumanTUI: async () => true }, policy: { roots: [data], lockRoot: locks, operations: ['bookkeeping.propose'], ttlMs: 30000, promptTimeoutMs: 1000 } });
    const approvals = new WeakMap(), authority = binding.authorization;
    return { binding, authority,
      async acquire() { const approval = await authority.authenticate({ locator: 'human-tui', request }); const lease = await authority.acquire({ request, approval }); approvals.set(lease, approval); return lease; },
      release: lease => authority.release({ lease, request }),
      assertHeld: lease => authority.assertHeld({ lease, request, approval: approvals.get(lease) })
    };
  }
  return { root, locks, data, file, request, owner, first: await owner(), peer: await owner() };
}

for (const kind of ['coordinator', 'tui']) test(`${kind}: concurrent release cannot unlink reacquired cooperating owner's record`, async t => {
  const f = await fixture(t, kind), lease = await f.first.acquire();
  const entered = barrier(), permitUnlink = barrier(), unlinked = barrier(), finish = barrier(), secondUnlink = barrier();
  const nativeUnlink = io.unlink; let calls = 0, firstRelease, duplicate;
  t.mock.method(io, 'unlink', async (...args) => {
    if (args[0] !== f.file) return nativeUnlink(...args);
    calls++; entered.resolve(); if (calls > 1) secondUnlink.resolve({ secondUnlink: true });
    await permitUnlink.promise; await nativeUnlink(...args); unlinked.resolve(); await finish.promise;
  }); syncBuiltinESMExports();
  let peerLease;
  try {
    // Both calls start without yielding. The first must claim release before
    // its first await; the second must reject without reaching any unlink.
    firstRelease = f.first.release(lease);
    duplicate = f.first.release(lease).then(() => ({ released: true }), error => ({ error }));
    const outcome = await Promise.race([duplicate, secondUnlink.promise]);
    assert.equal(outcome.error?.code, 'host-release-denied');
    await entered.promise;
    await assert.rejects(f.first.assertHeld(lease), { code: 'host-lease-lost' });
    assert.equal(calls, 1);
    permitUnlink.resolve(); await unlinked.promise;
    // Reacquire after the actual first unlink while its caller is still
    // deterministically paused inside release, before directory sync/close.
    peerLease = await f.peer.acquire(); const newRecord = await fs.readFile(f.file);
    await f.peer.assertHeld(peerLease);
    assert.equal((await duplicate).error.code, 'host-release-denied');
    finish.resolve(); await firstRelease;
    await assert.rejects(f.first.release(lease), { code: 'host-release-denied' });
    await assert.rejects(f.first.assertHeld(lease));
    assert.equal(calls, 1); assert.deepEqual(await fs.readFile(f.file), newRecord);
    await f.peer.assertHeld(peerLease);
  } finally {
    permitUnlink.resolve(); finish.resolve();
    await Promise.allSettled([firstRelease, duplicate]); restore(t);
    if (peerLease) await f.peer.release(peerLease);
  }
});

for (const kind of ['coordinator', 'tui']) test(`${kind}: assertion started before release cannot return held after release begins`, async t => {
  const f = await fixture(t, kind), lease = await f.first.acquire();
  const checking = barrier(), continueCheck = barrier(), unlinkEntered = barrier(), permitUnlink = barrier();
  const nativeLstat = io.lstat, nativeUnlink = io.unlink; let blocked = false, ordinary, releasing;
  t.mock.method(io, 'lstat', async (...args) => {
    if (args[0] === f.locks && !blocked) { blocked = true; checking.resolve(); await continueCheck.promise; }
    return nativeLstat(...args);
  });
  t.mock.method(io, 'unlink', async (...args) => { if (args[0] === f.file) { unlinkEntered.resolve(); await permitUnlink.promise; } return nativeUnlink(...args); }); syncBuiltinESMExports();
  try {
    ordinary = f.first.assertHeld(lease).then(() => ({ held: true }), error => ({ error }));
    await checking.promise; releasing = f.first.release(lease); await unlinkEntered.promise;
    // Original record still exists: denial is from the release-state guard,
    // not a read failure following unlink or a guessed scheduling delay.
    continueCheck.resolve(); assert.equal((await ordinary).error?.code, 'host-lease-lost');
    permitUnlink.resolve(); await releasing;
  } finally {
    continueCheck.resolve(); permitUnlink.resolve(); await Promise.allSettled([ordinary, releasing]); restore(t);
  }
});

for (const kind of ['coordinator', 'tui']) test(`${kind}: unlink failure consumes release attempt, retains record and cannot reuse lease`, async t => {
  const f = await fixture(t, kind), lease = await f.first.acquire(), record = await fs.readFile(f.file);
  const nativeUnlink = io.unlink, failure = Object.freeze(new Error('synthetic unlink failure')); let calls = 0;
  t.mock.method(io, 'unlink', async (...args) => { if (args[0] !== f.file) return nativeUnlink(...args); calls++; throw failure; }); syncBuiltinESMExports();
  try {
    await assert.rejects(f.first.release(lease), error => error === failure);
    await assert.rejects(f.first.assertHeld(lease));
    await assert.rejects(f.first.release(lease), { code: 'host-release-denied' });
    assert.equal(calls, 1); assert.deepEqual(await fs.readFile(f.file), record);
    await assert.rejects(f.peer.acquire(), { code: 'EEXIST' });
  } finally { restore(t); }
});

for (const kind of ['coordinator', 'tui']) test(`${kind}: replaced ownership record fails cleanup once, foreign bytes retained and lease unusable`, async t => {
  const f = await fixture(t, kind), lease = await f.first.acquire();
  await fs.rename(f.file, path.join(f.locks, 'old-record')); await fs.writeFile(f.file, 'foreign record', { mode: 0o600 });
  await assert.rejects(f.first.release(lease), { code: 'host-lease-lost' });
  await assert.rejects(f.first.assertHeld(lease)); await assert.rejects(f.first.release(lease), { code: 'host-release-denied' });
  assert.equal(await fs.readFile(f.file, 'utf8'), 'foreign record'); await assert.rejects(f.peer.acquire(), { code: 'EEXIST' });
});

test('TUI revocation still permits exactly one owned cleanup; completed release never authorizes reuse', async t => {
  const f = await fixture(t, 'tui'), lease = await f.first.acquire(); f.first.binding.stop();
  await assert.rejects(f.first.assertHeld(lease), { code: 'host-stopped' }); await f.first.release(lease);
  await assert.rejects(f.first.release(lease), { code: 'host-release-denied' }); await assert.rejects(f.first.assertHeld(lease)); assert.deepEqual(await fs.readdir(f.locks), []);
});

test('failure after unlink consumes lease; later cooperating owner cannot be removed by old retry', async t => {
  const f = await fixture(t, 'coordinator'), lease = await f.first.acquire(); const nativeOpen = io.open, nativeUnlink = io.unlink;
  const failure = Object.freeze(new Error('synthetic post-unlink sync-open failure')); let removed = false, calls = 0;
  t.mock.method(io, 'unlink', async (...args) => { const result = await nativeUnlink(...args); if (args[0] === f.file) { removed = true; calls++; } return result; });
  t.mock.method(io, 'open', async (...args) => { if (removed && args[0] === f.locks) throw failure; return nativeOpen(...args); }); syncBuiltinESMExports();
  try { await assert.rejects(f.first.release(lease), error => error === failure); }
  finally { restore(t); }
  const peerLease = await f.peer.acquire(), record = await fs.readFile(f.file);
  await assert.rejects(f.first.release(lease), { code: 'host-release-denied' }); await assert.rejects(f.first.assertHeld(lease));
  assert.equal(calls, 1); assert.deepEqual(await fs.readFile(f.file), record); await f.peer.assertHeld(peerLease); await f.peer.release(peerLease);
});

for (const bodyFailure of [false, true]) test(`release failure preserves exact frozen ${bodyFailure ? 'primary error' : 'readback receipt'} without retry`, async t => {
  const f = await fixture(t, 'tui'), nativeUnlink = io.unlink; let calls = 0;
  const primary = Object.freeze(new Error('synthetic primary after publication')), receipt = Object.freeze({ published: true, verified: true });
  t.mock.method(io, 'unlink', async (...args) => { if (args[0] !== f.file) return nativeUnlink(...args); calls++; throw new Error('synthetic release failure'); }); syncBuiltinESMExports();
  try {
    await assert.rejects(withMutation({ options: { 'allow-write': true, approval: 'human-tui' }, request: f.request, adapters: createAdapters({ authorization: f.first.authority }), freshCheck: async () => {}, publish: async ({ assertHeld }) => {
      await assertHeld(); await fs.writeFile(f.request.paths[0], 'actual disposable publication'); await assertHeld();
      if (bodyFailure) throw primary; return receipt;
    } }), error => bodyFailure ? error === primary && mutationCleanupDiagnostic(error)?.code === 'coordination-release-failed' : error instanceof MutationCleanupError && error.completedResult === receipt);
    assert.equal(calls, 1); assert.equal(await fs.readFile(f.request.paths[0], 'utf8'), 'actual disposable publication');
  } finally { restore(t); }
});

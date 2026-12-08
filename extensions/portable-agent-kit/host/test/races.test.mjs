import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createTUIAuthorization, qualifyDurability } from '../index.mjs';

async function setup(t, { timeout = 200 } = {}) {
  const root = await fs.mkdtemp('/private/tmp/agentkit-host-race-'); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'data'), locks = path.join(root, 'locks'); await fs.mkdir(data, { mode: 0o700 }); await fs.mkdir(locks, { mode: 0o700 });
  const ctx = { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => 'synthetic' }, ui: { confirm: async () => true } };
  const gateway = { assertHumanTUI: async () => true };
  const policy = { roots: [data], lockRoot: locks, operations: ['bookkeeping.propose', 'host.durability.qualify'], ttlMs: 10000, promptTimeoutMs: timeout };
  const binding = await createTUIAuthorization({ policy, ctx, gateway });
  const request = { version: '1.0.0', operationId: 'race', operation: 'bookkeeping.propose', paths: [path.join(data, 'out')], base: 'base', inputHashes: [], purpose: 'persistence' };
  const auth = () => binding.authorization.authenticate({ request, locator: 'human-tui' });
  const acquire = async () => { const approval = await auth(); return { approval, lease: await binding.authorization.acquire({ request, approval }) }; };
  return { root, data, locks, ctx, gateway, binding, request, auth, acquire };
}
test('complete prompt escapes terminal/bidi controls and refuses oversized requests', async t => {
  const f = await setup(t); let shown; f.ctx.ui.confirm = async (_title, message) => { shown = message; return true; };
  f.request.operationId = 'exact\u202e\u009b'; await f.auth();
  assert(!shown.includes('\u202e')); assert(!shown.includes('\u009b')); assert(shown.includes('\\u202e')); assert.equal(JSON.parse(shown).request.operationId, f.request.operationId);
  f.request.operationId = 'x'.repeat(20000); await assert.rejects(f.auth(), { code: 'host-request-bound' });
});
test('gateway timeout cannot hang forever or promote late affirmative into authority', async t => {
  const f = await setup(t, { timeout: 20 }); let resolve; f.gateway.assertHumanTUI = () => new Promise(r => { resolve = r; });
  await assert.rejects(f.auth(), { code: 'host-human-unavailable' }); resolve(true); assert.deepEqual(await fs.readdir(f.locks), []);
});
test('gateway UI substitution and session/mode mutation are denied', async t => {
  const f = await setup(t); f.gateway.assertHumanTUI = async () => { f.ctx.ui = { confirm: async () => true }; return true; };
  await assert.rejects(f.auth(), { code: 'host-human-unavailable' }); assert.deepEqual(await fs.readdir(f.locks), []);
});
test('prompt overlap refused; terminal stop cancels pending UI with no subsequent work', async t => {
  const f = await setup(t); let displayed; const started = new Promise(resolve => { displayed = resolve; }); f.ctx.ui.confirm = () => { displayed(); return new Promise(() => {}); };
  const pending = f.auth(); await started; await assert.rejects(f.auth(), { code: 'host-prompt-busy' });
  f.binding.acceptRestriction({ code: 'DAILY_CAP_EXCEEDED' }); await assert.rejects(pending); await assert.rejects(f.auth(), { code: 'host-stopped' }); assert.deepEqual(await fs.readdir(f.locks), []);
});
test('failed acquisition consumes token, no reacquisition after first owner release', async t => {
  const f = await setup(t); const first = await f.acquire(); const approval = await f.auth();
  await assert.rejects(f.binding.authorization.acquire({ request: f.request, approval }), { code: 'EEXIST' }); await f.binding.authorization.release({ lease: first.lease, request: f.request });
  await assert.rejects(f.binding.authorization.acquire({ request: f.request, approval }), { code: 'host-approval-denied' });
  await assert.rejects(f.binding.authorization.assertHeld({ ...first, request: f.request })); await assert.rejects(f.binding.authorization.release({ lease: first.lease, request: f.request }));
});
test('changed root inode prevents lease assertion/release and never deletes foreign lock', async t => {
  const f = await setup(t); const held = await f.acquire(); await fs.rename(f.locks, path.join(f.root, 'old-locks')); await fs.mkdir(f.locks, { mode: 0o700 }); await fs.writeFile(path.join(f.locks, 'exclusive.lock'), 'foreign', { mode: 0o600 });
  await assert.rejects(f.binding.authorization.assertHeld({ ...held, request: f.request })); await assert.rejects(f.binding.authorization.release({ lease: held.lease, request: f.request }));
  assert.equal(await fs.readFile(path.join(f.locks, 'exclusive.lock'), 'utf8'), 'foreign'); assert.equal((await fs.stat(path.join(f.root, 'old-locks/exclusive.lock'))).isFile(), true);
});
test('replaced lock inode with byte-identical record is not owned and is retained', async t => {
  const f = await setup(t); const held = await f.acquire(); const file = path.join(f.locks, 'exclusive.lock'), bytes = await fs.readFile(file); await fs.rename(file, path.join(f.locks, 'old')); await fs.writeFile(file, bytes, { mode: 0o600 });
  await assert.rejects(f.binding.authorization.assertHeld({ ...held, request: f.request })); await assert.rejects(f.binding.authorization.release({ lease: held.lease, request: f.request })); assert.deepEqual(await fs.readFile(file), bytes);
});
test('unsupported filesystem type, cancellation during qualification and replaced root deny', async t => {
  const f = await setup(t); f.request.operation = 'host.durability.qualify'; f.request.paths = [f.data]; const held = await f.acquire(), type = (await fs.statfs(f.data)).type;
  await assert.rejects(qualifyDurability({ binding: f.binding, lease: held.lease, root: f.data, filesystemTypes: [type + 1] }), { code: 'host-durability-unavailable' });
  const provider = await qualifyDurability({ binding: f.binding, lease: held.lease, root: f.data, filesystemTypes: [type] });
  let checks = 0; const cancelled = { assertLease: async lease => { if (++checks === 4) f.binding.stop(); return f.binding.assertLease(lease); } };
  await assert.rejects(qualifyDurability({ binding: cancelled, lease: held.lease, root: f.data, filesystemTypes: [type] })); assert.deepEqual(await fs.readdir(f.data), []);
  await f.binding.authorization.release({ lease: held.lease, request: f.request });
  await fs.rename(f.data, path.join(f.root, 'old-data')); await fs.mkdir(f.data, { mode: 0o700 }); assert.equal(await provider.assertSupported({ paths: [path.join(f.data, 'future')] }), false);
});

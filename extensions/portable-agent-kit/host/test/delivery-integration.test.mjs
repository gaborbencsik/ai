// Real native Git only in the existing group-owned disposable fixture.
// Human UI and external reconciler remain deliberately synthetic, not live acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, command, deliveryOptions, context } from '../../cli/groups/workspace/test/fixtures.mjs';
import { execute } from '../../cli/groups/delivery/index.mjs';
import { createAdapters } from '../../cli/common/adapters.mjs';
import { createTUIAuthorization, createGitPolicyAdapter } from '../index.mjs';

for (const failure of ['none', 'reconciliation', 'release']) test(`existing delivery core + host bindings preserve actual native CAS facts: ${failure}`, async t => {
  const f = await fixture(t); const locks = path.join(f.root, 'host-locks'); await fs.mkdir(locks, { mode: 0o700 }); let confirmations = 0;
  const ctx = { mode: 'tui', hasUI: true, sessionManager: { getSessionId: () => 'synthetic-integration-session' }, ui: { confirm: async () => { confirmations++; return true; } } };
  const binding = await createTUIAuthorization({ ctx, gateway: { assertHumanTUI: async ({ ctx: actual }) => actual === ctx }, policy: { operations: ['delivery.prepare', 'delivery.commit'], roots: [f.repo, f.prepared], lockRoot: locks, ttlMs: 30000, promptTimeoutMs: 1000 } });
  const person = { name: 'Fixture', email: 'fixture@example.invalid', date: '1700000000 +0000' };
  const gitPublication = await createGitPolicyAdapter({ binding, policies: [{ repo: f.repo, expectedOldHead: f.base, policy: { version: '1.0.0', ref: 'refs/heads/fixture', author: person, committer: person, hooks: 'none', signing: 'none', objectWrites: true, refUpdate: 'expected-old-head', worktreeWrites: false } }], readOnlyReconcile: async () => { if (failure === 'reconciliation') throw new Error('synthetic external readback failure'); return undefined; } });
  let release = binding.authorization.release;
  const authorization = failure === 'release' ? { ...binding.authorization, release: async arg => { await release(arg); if (arg.request.operation === 'delivery.commit') throw new Error('synthetic after own release'); } } : binding.authorization;
  const adapters = createAdapters({ authorization, gitPublication });
  const options = { ...deliveryOptions(f), approval: 'human-tui' };
  const prepared = await execute({ action: 'prepare', options, context: context(adapters) }); assert.equal(prepared.outcome, 'success', JSON.stringify(prepared)); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base);
  const result = await execute({ action: 'commit', options: { manifest: prepared.data.path, repo: f.repo, message: 'synthetic host integration', 'allow-write': true, approval: 'human-tui' }, context: context(adapters) });
  assert.equal(result.outcome, failure === 'none' ? 'success' : 'denied', JSON.stringify(result)); assert.equal(result.data.published, true); assert.equal(result.data.verified, failure !== 'reconciliation'); assert.equal(result.data.manifest.data.publication.callbackInvocations, 1); assert.notEqual(command(f.repo, ['rev-parse', 'HEAD']), f.base);
  if (failure === 'release') assert(result.diagnostics.some(d => d.code === 'coordination-release-failed'));
  assert.equal(confirmations, 2); assert.deepEqual(await fs.readdir(locks), []);
  // Existing group owns factual independent readback, not a host-fabricated receipt.
  assert.equal(command(f.repo, ['show', '-s', '--format=%P', 'HEAD']), f.base);
});

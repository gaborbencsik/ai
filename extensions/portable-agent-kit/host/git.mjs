import { canonicalJSON, exactKeys, fail } from '../cli/common/core.mjs';
import { validateCommitRequest } from '../cli/common/manifests.mjs';
import { validatePolicy } from '../cli/groups/delivery/git.mjs';
import { canonicalRoot, frozenCopy } from './policy.mjs';

// No Git commands here: native expected-old CAS and factual readback remain
// group-owned. A separately trusted read-only reconciler is mandatory.
export async function createGitPolicyAdapter({ binding, policies, readOnlyReconcile } = {}) {
  if (typeof binding?.assertLease !== 'function' || typeof readOnlyReconcile !== 'function' || !Array.isArray(policies) || !policies.length) fail('host-git-unavailable', 'Explicit Git policies, lease binding and trusted read-only reconciler required');
  const entries = [];
  for (const entry of policies) {
    exactKeys(entry, ['repo', 'expectedOldHead', 'policy']);
    const repo = await canonicalRoot(entry.repo); const copy = frozenCopy(entry);
    validatePolicy(copy.policy, copy.policy.ref);
    // Reuse the group's canonical ref/OID shape validator without copying Git
    // logic. This local structural projection is NEVER an approval, commit
    // proof, publishable request, native operation or provider result.
    validateCommitRequest({ version: '1.0.0', operationId: 'structural-policy-check',
      ref: copy.policy.ref, expectedOldHead: copy.expectedOldHead,
      expectedParent: copy.expectedOldHead, newCommit: copy.expectedOldHead,
      expectedTree: copy.expectedOldHead, paths: ['shape-check-one', 'shape-check-two'],
      preservationHash: '0'.repeat(64) });
    if (entries.some(e => e.repo === repo && e.policy.ref === copy.policy.ref)) fail('host-git-unavailable', 'Ambiguous Git policy');
    entries.push(copy);
  }
  function select(repo, request) {
    const matches = entries.filter(e => e.repo === repo && e.expectedOldHead === (request.expectedOldHead ?? request.base));
    if (matches.length !== 1 || (request.ref && matches[0].policy.ref !== request.ref)) fail('host-git-denied', 'Canonical repository/ref/expected-old-HEAD policy unavailable');
    return matches[0];
  }
  const used = new WeakSet(); const pending = new Map();
  return Object.freeze({ version: '1.0.0', identity: 'host-exact-git-policy-v1',
    async validatePolicy({ repo, request }) {
      if (request.operation !== 'delivery.commit' || request.purpose !== 'publication' || !request.paths.includes(repo)) fail('host-git-denied', 'Expected delivery publication request');
      return select(repo, request).policy;
    },
    async compareAndSwap({ repo, request, lease, publish }) {
      const exact = frozenCopy(validateCommitRequest(frozenCopy(request))); select(repo, exact);
      const write = await binding.assertLease(lease);
      if (write.operation !== 'delivery.commit' || write.purpose !== 'publication' || write.operationId !== exact.operationId || write.base !== exact.expectedOldHead || !write.paths.includes(repo) || typeof publish !== 'function' || used.has(lease)) fail('host-git-denied', 'CAS does not match the approved live lease or is replayed');
      used.add(lease);
      await binding.assertLease(lease);
      const proof = await publish(); // exactly once, awaited, exact proof returned
      exactKeys(proof, ['ref', 'expectedOldHead', 'newCommit', 'published']);
      if (proof.ref !== exact.ref || proof.expectedOldHead !== exact.expectedOldHead || proof.newCommit !== exact.newCommit || proof.published !== true) fail('host-git-proof-denied', 'Group callback did not return the exact actual CAS proof');
      // Store only trusted request/lease, never manufacture a delivery receipt.
      await binding.assertLease(lease);
      // The shared exclusive coordinator permits only one live publication;
      // retain at most one reconciliation entry, never historical lease tokens.
      pending.clear(); pending.set(canonicalJSON({ repo, request: exact }), lease);
      return proof;
    },
    async reconcile({ repo, request }) {
      const exact = frozenCopy(validateCommitRequest(frozenCopy(request))); select(repo, exact);
      const key = canonicalJSON({ repo, request: exact }); const lease = pending.get(key);
      if (!lease) fail('host-git-denied', 'No exact owned publication to reconcile');
      try {
        await binding.assertLease(lease);
        const actual = await readOnlyReconcile({ repo, request: exact });
        await binding.assertLease(lease);
        return actual; // group independently reconciles and retains actual facts
      } finally { pending.delete(key); }
    }
  });
}

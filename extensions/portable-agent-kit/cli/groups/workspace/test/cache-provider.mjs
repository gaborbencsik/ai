import * as fs from 'node:fs/promises';
import { sha256 } from '../../../common/core.mjs';
import { createAdapters } from '../../../common/adapters.mjs';
import { trusted } from './fixtures.mjs';

// Synthetic host authority owns disposable fixture scopes and independent cache/domain leases.
export function cacheAuthority(f, { denyCache = false, onCacheAcquire, onCacheHeld, revokeAfterCommit = false } = {}) {
  const base = trusted(f); const domain = base.require('authorization'); const git = base.require('gitPublication'); const leases = new Set(); let revoked = false;
  const authorization = {
    version: '1.0.0', identity: 'test-only-cache-and-domain-authority',
    async authenticate({ locator, request }) {
      if (request.purpose !== 'cache') return domain.authenticate({ locator, request });
      const operations = ['workspace.create.cache', 'workspace.verify.cache', 'workspace.diff.cache', 'delivery.check.cache', 'delivery.prepare.cache', 'delivery.commit.cache', 'delivery.verify.cache'];
      if (denyCache || locator !== 'trusted-test' || request.base !== f.base || request.paths.length !== 1 || request.paths[0] !== f.cache || !operations.includes(request.operation)) return null;
      const files = [f.taskFile, f.manifest, f.candidateFile, f.createdFile, f.preparedFile, f.receiptFile].filter(Boolean);
      const hashes = await Promise.all(files.map(async p => sha256(await fs.readFile(p))));
      if (!request.inputHashes.some(h => hashes.includes(h))) return null;
      return { synthetic: true, cache: true };
    },
    async acquire({ request, approval }) {
      const lease = approval.cache ? { cache: true } : { domain: await domain.acquire({ request, approval }) }; leases.add(lease);
      if (lease.cache) await onCacheAcquire?.(); return lease;
    },
    async assertHeld({ lease, request, approval }) {
      if (!leases.has(lease)) return false;
      if (lease.cache) return !revoked && await onCacheHeld?.() !== false;
      return domain.assertHeld({ lease: lease.domain, request, approval });
    },
    async release({ lease, request }) { if (!lease.cache) await domain.release({ lease: lease.domain, request }); leases.delete(lease); }
  };
  const gitPublication = { ...git, async compareAndSwap(arg) { const proof = await git.compareAndSwap(arg); if (revokeAfterCommit) revoked = true; return proof; } };
  return createAdapters({ authorization, gitPublication });
}

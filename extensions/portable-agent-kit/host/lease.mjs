import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalPath, canonicalJSON, fail, readSnapshot } from '../cli/common/core.mjs';

const inode = s => `${s.dev}:${s.ino}`;
async function privateDirectory(root) {
  await canonicalPath(root);
  const s = await fs.lstat(root);
  if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o777) !== 0o700) fail('host-lock-root-denied', 'Existing process-owned mode-0700 lock root required');
  return inode(s);
}
// One canonical fixed lock serializes all operations using this policy root,
// including overlapping paths. Peers MUST use the same owner-approved root.
// No PID-based liveness inference, retries, stale cleanup or lock stealing.
export async function createExclusiveCoordinator(root) {
  const rootIdentity = await privateDirectory(root);
  const file = path.join(root, 'exclusive.lock'); const states = new WeakMap();
  async function checkRoot() { if (await privateDirectory(root) !== rootIdentity) fail('host-lease-lost', 'Lock root identity changed'); }
  function assertUsable(state, cleanupOwner) {
    if (!state || state.released || (state.releasing && state.releasing !== cleanupOwner)) fail('host-lease-lost', 'Lease is not owned, releasing or has been released');
  }
  async function check(state, cleanupOwner) {
    assertUsable(state, cleanupOwner);
    await checkRoot();
    const s = await state.handle.stat();
    const live = await readSnapshot(file, { maxBytes: 4096, rejectHardlinks: true });
    const l = await fs.lstat(file);
    if (inode(s) !== state.inode || inode(l) !== state.inode || s.nlink !== 1 || l.uid !== process.getuid?.() || (l.mode & 0o777) !== 0o600 || live.bytes.toString() !== state.record) fail('host-lease-lost', 'Ownership record changed; foreign state is retained');
    // An ordinary assertion already in flight cannot survive release starting.
    assertUsable(state, cleanupOwner);
  }
  return Object.freeze({
    file,
    async acquire({ sessionId, digest, expiresAt }) {
      await checkRoot();
      const record = canonicalJSON({ version: '1.0.0', owner: randomUUID(), pid: process.pid, sessionId, digest, expiresAt }) + '\n';
      // O_EXCL and O_NOFOLLOW, never overwrite an existing ownership record.
      const handle = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const lease = Object.freeze(Object.create(null));
      const state = { handle, record, inode: inode(await handle.stat()), releasing: null, released: false };
      states.set(lease, state);
      try {
        await handle.writeFile(record); await handle.sync();
        const dir = await fs.open(root, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
        await check(state); return lease;
      } catch (error) {
        // Failed creation is retained for explicit human recovery, not guessed stale.
        state.released = true; await handle.close(); throw error;
      }
    },
    async assertHeld(lease) { const state = states.get(lease); await check(state); assertUsable(state); return true; },
    async release(lease) {
      const state = states.get(lease);
      if (!state || state.releasing || state.released) fail('host-release-denied', 'Only an unreleased owned lease may begin its single release attempt');
      // Claim before the first await. Only this cleanup may verify ownership;
      // concurrent releases and ordinary assertions cannot enter the window.
      const cleanupOwner = Symbol('owned-release'); state.releasing = cleanupOwner;
      try {
        await check(state, cleanupOwner);
        // Private cooperating lock namespace is a required host contract. Node has
        // no inode-conditional unlink; hostile same-UID mutation is not excluded.
        await fs.unlink(file);
        const dir = await fs.open(root, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
      } finally { state.released = true; await state.handle.close(); }
    }
  });
}

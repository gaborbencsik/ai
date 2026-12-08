import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { canonicalPath, exactKeys, fail, overlaps, readSnapshot } from '../cli/common/core.mjs';
import { canonicalRoot } from './policy.mjs';

// Qualification only proves these syscall/readback checks on this explicitly
// supported filesystem. It is NOT a power-loss or global durability guarantee.
export async function qualifyDurability({ binding, lease, root, filesystemTypes } = {}) {
  if (typeof binding?.assertLease !== 'function') fail('host-durability-unavailable', 'Authentic lease binding required');
  const request = await binding.assertLease(lease);
  if (request.operation !== 'host.durability.qualify' || request.purpose !== 'persistence' || request.paths.length !== 1 || request.paths[0] !== root) fail('host-durability-denied', 'Exact fixture-root qualification approval required');
  await canonicalRoot(root);
  if (!Array.isArray(filesystemTypes) || !filesystemTypes.length || filesystemTypes.some(n => !Number.isSafeInteger(n) || n < 0)) fail('host-durability-unavailable', 'Explicit supported filesystem type policy required');
  const stat = await fs.stat(root), info = await fs.statfs(root);
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) fail('host-durability-unavailable', 'Qualification root must be process-owned mode-0700');
  if (!filesystemTypes.includes(info.type)) fail('host-durability-unavailable', 'Filesystem not explicitly supported');
  const assertHeld = () => binding.assertLease(lease);
  let fixture, created = false, renamed = false;
  const bytes = randomBytes(128); let fixtureIdentity;
  try {
    await assertHeld(); fixture = await fs.mkdtemp(path.join(root, '.agentkit-fsync-'));
    const s = await fs.stat(fixture); fixtureIdentity = `${s.dev}:${s.ino}`;
    await fs.chmod(fixture, 0o700);
    await assertHeld();
    const handle = await fs.open(path.join(fixture, 'before'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); created = true;
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await assertHeld(); await fs.rename(path.join(fixture, 'before'), path.join(fixture, 'after')); renamed = true;
    const dir = await fs.open(fixture, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
    await assertHeld(); const read = await readSnapshot(path.join(fixture, 'after'), { rejectHardlinks: true });
    if (!read.bytes.equals(bytes)) fail('host-durability-unavailable', 'Fixture durable readback mismatch');
    await assertHeld();
  } finally {
    // Cleanup is confined to the exact owned fixture, never recursive, even
    // after cancellation. Foreign/replaced namespace is retained and fails.
    if (fixture) {
      await canonicalPath(fixture); const s = await fs.lstat(fixture);
      if (`${s.dev}:${s.ino}` !== fixtureIdentity || s.uid !== process.getuid?.()) fail('host-durability-cleanup-denied', 'Fixture ownership changed');
      if (created) {
        const file = path.join(fixture, renamed ? 'after' : 'before');
        const read = await readSnapshot(file, { rejectHardlinks: true });
        if (!read.bytes.equals(bytes)) fail('host-durability-cleanup-denied', 'Foreign fixture contents retained');
        await fs.unlink(file);
      }
      await fs.rmdir(fixture);
      const dir = await fs.open(root, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
    }
  }
  await assertHeld();
  return Object.freeze({ version: '1.0.0', identity: 'host-root-local-fsync-qualified-v1',
    async assertSupported(value) {
      exactKeys(value, ['paths'], ['journal']);
      if (!Array.isArray(value.paths) || !value.paths.length) return false;
      const current = await fs.stat(root); const currentFS = await fs.statfs(root);
      if (current.dev !== stat.dev || current.ino !== stat.ino || currentFS.type !== info.type) return false;
      for (const target of [...value.paths, ...(value.journal ? [value.journal] : [])]) {
        if (typeof target !== 'string' || !path.isAbsolute(target) || !overlaps(root, target)) return false;
        if (await canonicalPath(target, { allowMissing: true }) !== target) return false;
        // Find an existing parent without leaving the qualified policy root.
        let existing = target;
        for (;;) {
          try { const s = await fs.lstat(existing); if (s.dev !== stat.dev || (await fs.statfs(existing)).type !== info.type) return false; break; }
          catch (e) { if (e.code !== 'ENOENT' || existing === root) throw e; existing = path.dirname(existing); }
        }
      }
      return true;
    }
  });
}

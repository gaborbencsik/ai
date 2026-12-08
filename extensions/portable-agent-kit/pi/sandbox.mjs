import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fail } from '../cli/common/core.mjs';

export const KIT_ROOT = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
export const WORKER = path.join(KIT_ROOT, 'pi/worker.mjs');
export const GIT = '/Library/Developer/CommandLineTools/usr/bin/git';
export const SANDBOX = '/usr/bin/sandbox-exec';
export const SYSTEM_READS = Object.freeze(['/usr/lib', '/System/Library', '/System/Cryptexes/OS/System/Library/dyld', '/System/Volumes/Preboot/Cryptexes/OS/System/Library/dyld']);
const quote = value => {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value) || !path.isAbsolute(value)) fail('wrapper-policy', 'Unsupported sandbox path');
  return JSON.stringify(value);
};
const literal = value => `(literal ${quote(value)})`;
const subpath = value => `(subpath ${quote(value)})`;
export function sandboxProfile({ roots, node, git = GIT, code = KIT_ROOT }) {
  const sink = fs.lstatSync('/dev/null');
  if (!sink.isCharacterDevice() || sink.isSymbolicLink() || sink.uid !== 0 || fs.realpathSync('/dev/null') !== '/dev/null') fail('wrapper-null-device-unavailable', 'Fixed canonical root-owned null character device required');
  if (!roots?.length || roots.includes('/')) fail('wrapper-policy', 'Explicit confined data roots required');
  const ancestors = new Set(['/']);
  for (const value of [...roots, node, git, code, ...SYSTEM_READS]) { let p = path.dirname(value); while (p !== path.dirname(p)) { ancestors.add(p); p = path.dirname(p); } }
  return `(version 1)
(deny default)
; Explicit owner-approved device-only exception; no persistent file writes.
(allow file-write-data (literal "/dev/null"))
(allow file-read-metadata ${[...ancestors].map(literal).join(' ')})
(allow file-read* ${literal('/')} ${literal('/dev/null')} ${literal(node)} ${literal(git)} ${SYSTEM_READS.map(subpath).join(' ')})
(allow file-read* ${roots.map(subpath).join(' ')})
(with-filter (process-path ${quote(SANDBOX)}) (allow process-exec ${literal(node)}))
(with-filter (process-path ${quote(node)})
  (allow file-read* ${literal(node)} ${literal(git)} ${subpath(code)})
  (allow process-fork)
  (allow signal (target children))
  (allow process-exec ${literal(git)}))
(with-filter (process-path ${quote(git)}) (allow file-read* ${literal(git)}))
(allow sysctl-read)
(allow signal (target self))
`;
}
export function executables() {
  if (process.platform !== 'darwin' || process.versions.node.split('.')[0] !== '24') fail('wrapper-unavailable-platform', 'Only the tested macOS / Node24 route is implemented');
  for (const key of Object.keys(process.env)) if (['NODE_OPTIONS', 'NODE_PATH'].includes(key) || /^(DYLD_|LD_)/.test(key)) fail('wrapper-environment-denied', 'Runtime injection environment is not supported');
  const node = fs.realpathSync(process.execPath);
  for (const file of [node, GIT, SANDBOX]) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || !(stat.mode & 0o111) || fs.realpathSync(file) !== file) fail('wrapper-unavailable-executable', 'Fixed reviewed executable is unavailable');
  }
  return { node, git: GIT };
}

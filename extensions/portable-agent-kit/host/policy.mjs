import path from 'node:path';
import * as fs from 'node:fs/promises';
import { canonicalPath, canonicalJSON, exactKeys, fail, overlaps } from '../cli/common/core.mjs';
import { validateWriteRequest } from '../cli/common/adapters.mjs';

// These are implementation operations, not a normative document extraction policy.
export const OPERATIONS = Object.freeze({
  'workspace.create': 'publication', 'evidence pack': 'publication',
  'bookkeeping.propose': 'persistence', 'bookkeeping.apply': 'publication',
  'bookkeeping.apply.recovery': 'recovery', 'delivery.prepare': 'persistence',
  'delivery.commit': 'publication', 'host.durability.qualify': 'persistence',
  'workspace.verify.cache': 'cache', 'workspace.diff.cache': 'cache',
  'immutable-schema-cache': 'cache', 'immutable-validation-cache': 'cache'
});
export function frozenCopy(value) {
  const copy = JSON.parse(canonicalJSON(value));
  const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
  return freeze(copy);
}
export async function canonicalRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || root === path.parse(root).root) fail('host-root-denied', 'Explicit non-filesystem canonical root required');
  const canonical = await canonicalPath(root);
  if (canonical !== root || !(await fs.lstat(root)).isDirectory()) fail('host-root-denied', 'Root must already be a canonical directory');
  return canonical;
}
export async function createHostPolicy(value) {
  exactKeys(value, ['operations', 'roots', 'lockRoot', 'ttlMs', 'promptTimeoutMs']);
  if (!Array.isArray(value.operations) || !value.operations.length || new Set(value.operations).size !== value.operations.length || value.operations.some(op => !Object.hasOwn(OPERATIONS, op))) fail('host-policy-denied', 'Closed supported operation allowlist required');
  if (!Array.isArray(value.roots) || !value.roots.length || new Set(value.roots).size !== value.roots.length) fail('host-policy-denied', 'Explicit unique roots required');
  for (const key of ['ttlMs', 'promptTimeoutMs']) if (!Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > 300000) fail('host-policy-denied', 'Timeout must be 1..300000 milliseconds');
  const roots = await Promise.all(value.roots.map(canonicalRoot));
  const lockRoot = await canonicalRoot(value.lockRoot);
  return frozenCopy({ ...value, roots, lockRoot });
}
export async function boundRequest(request, policy) {
  const copy = frozenCopy(request); const { digest } = validateWriteRequest(copy);
  if (!policy.operations.includes(copy.operation) || OPERATIONS[copy.operation] !== copy.purpose) fail('host-operation-denied', 'Operation/purpose is not allowed by trusted host policy');
  if (Buffer.byteLength(canonicalJSON(copy)) > 16384) fail('host-request-bound', 'Confirmation request exceeds 16 KiB');
  for (const p of copy.paths) {
    if (!path.isAbsolute(p) || !policy.roots.some(root => overlaps(root, p))) fail('host-root-denied', 'Request path outside trusted roots');
    if (await canonicalPath(p, { allowMissing: true }) !== p) fail('host-root-denied', 'Request path must be canonical without data symlinks');
    if (overlaps(p, policy.lockRoot) || overlaps(policy.lockRoot, p)) fail('host-root-denied', 'Data scope cannot overlap coordination root');
  }
  return { request: copy, digest };
}

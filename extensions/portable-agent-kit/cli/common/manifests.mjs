import { fileURLToPath } from 'node:url';
import { exactKeys, fail, memberPath, LIMITS, canonicalJSON, sha256 } from './core.mjs';
import { validateSchema } from './validation.mjs';
export const COMMON_SCHEMA = fileURLToPath(new URL('../schemas/common.schema.json', import.meta.url));
export const unprovenAxes = () => ({ sourceExecution: 'not_run', qualification: 'not_run', helperOnly: false, prerequisites: 'unproven', targetOutcome: null, completeDeliverable: 'unproven' });
export function createManifest(kind, { sources = [], artifacts = [], axes = unprovenAxes(), data = {} } = {}) {
  return { version: '1.0.0', kind, sources, artifacts, axes, data };
}
export async function validateManifest(value, { kind, domainValidator } = {}) {
  const result = await validateSchema(value, COMMON_SCHEMA);
  if (!result.valid) return result;
  if (kind && value.kind !== kind) fail('input-shape', 'Unexpected manifest kind');
  if (value.artifacts.length > LIMITS.files) fail('input-bound', 'Artifact count exceeds bound');
  const seen = new Set();
  for (const artifact of value.artifacts) { memberPath(artifact.path); if (seen.has(artifact.path)) fail('input-shape', 'Duplicate artifact member'); seen.add(artifact.path); }
  for (const source of value.sources) if (source.kind === 'committed' && !source.commit) fail('input-shape', 'Committed source requires commit identity');
  if (domainValidator) await domainValidator(value.data);
  return result;
}
export function validateRefMetadata(value) {
  exactKeys(value, ['reference', 'resolution']);
  if (typeof value.reference !== 'string' || !/^result:[^\s]+$/.test(value.reference) || value.resolution !== 'unresolved') fail('input-shape', 'Unsupported opaque result metadata');
  return value;
}
export async function resolveProof(reference, adapters) {
  validateRefMetadata({ reference, resolution: 'unresolved' });
  const provider = adapters.require('resolver');
  const proof = await provider.resolve({ reference });
  if (!proof) fail('unavailable-proof', 'Authorized resolver did not provide proof');
  return proof;
}
// Contracts for group publication implementations; these do not authenticate or perform publication.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const gitObject = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
function validBranchRef(ref) {
  return typeof ref === 'string' && ref.startsWith('refs/heads/') && !/[\x00-\x20\x7f~^:?*\[\\]/.test(ref) && !ref.includes('..') && !ref.includes('@{') && !ref.endsWith('.') && ref.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.lock'));
}
export function validateCommitRequest(value) {
  exactKeys(value, ['version', 'operationId', 'ref', 'expectedOldHead', 'newCommit', 'expectedParent', 'expectedTree', 'paths', 'preservationHash']);
  if (value.version !== '1.0.0' || typeof value.operationId !== 'string' || !value.operationId || !validBranchRef(value.ref) || value.expectedParent !== value.expectedOldHead || [value.expectedOldHead, value.newCommit, value.expectedParent, value.expectedTree].some(h => !gitObject(h)) || !digest(value.preservationHash) || !Array.isArray(value.paths) || value.paths.length !== 2 || new Set(value.paths).size !== 2) fail('input-shape', 'Invalid exact-pair expected-old-HEAD commit request');
  value.paths.forEach(memberPath); return value;
}
export function validateJournal(value) {
  exactKeys(value, ['version', 'operationId', 'proposalHash', 'state', 'files', 'preservationHash']);
  if (value.version !== '1.0.0' || typeof value.operationId !== 'string' || !value.operationId || !['pending', 'recovery-required', 'completed'].includes(value.state) || !digest(value.proposalHash) || !digest(value.preservationHash) || !Array.isArray(value.files) || value.files.length !== 2) fail('input-shape', 'Invalid two-file journal');
  const seen = new Set();
  for (const file of value.files) {
    exactKeys(file, ['path', 'preimageHash', 'candidateHash', 'published', 'readbackHash']);
    memberPath(file.path);
    if (seen.has(file.path) || !digest(file.preimageHash) || !digest(file.candidateHash) || typeof file.published !== 'boolean' || (file.readbackHash !== null && !digest(file.readbackHash)) || (file.published && file.readbackHash !== file.candidateHash)) fail('input-shape', 'Contradictory journal identities'); seen.add(file.path);
  }
  if (value.state === 'completed' && value.files.some(f => !f.published)) fail('input-shape', 'Incomplete journal cannot claim completion'); return value;
}
export function classifyRecovery(journal, currentHashes) {
  validateJournal(journal);
  if (!Array.isArray(currentHashes) || currentHashes.length !== 2) fail('input-shape', 'Both current file hashes required');
  return journal.files.map((f, i) => {
    if (currentHashes[i] === f.candidateHash) return { path: f.path, state: 'candidate' };
    if (currentHashes[i] === f.preimageHash && !f.published && journal.state !== 'completed') return { path: f.path, state: 'preimage' };
    fail('recovery-required', 'Current hash contradicts journal; no repair authorized');
  });
}
export function preservationDigest(records) {
  if (!Array.isArray(records)) fail('input-shape', 'Preservation records required');
  const seen = new Set();
  for (const r of records) {
    exactKeys(r, ['path', 'sha256', 'mode', 'kind']); memberPath(r.path);
    if (seen.has(r.path) || !digest(r.sha256) || typeof r.mode !== 'string' || typeof r.kind !== 'string') fail('input-shape', 'Invalid preservation identity'); seen.add(r.path);
  }
  return sha256(canonicalJSON([...records].sort((a, b) => a.path.localeCompare(b.path, 'en'))));
}

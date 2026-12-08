import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJSON, canonicalPath, confinedPath, exactKeys, fail, readJSON, readSnapshot, sha256, overlaps } from '../../common/core.mjs';
import { COMMON_SCHEMA } from '../../common/manifests.mjs';
import { immutableSchema } from './cache.mjs';
import { safeMember, objectId, committedFile, proof, repository } from './git.mjs';
export const SCHEMA = fileURLToPath(new URL('./schema.json', import.meta.url));
export async function jsonInput(file, options = {}) { return readJSON(file, { maxBytes: options['max-input-bytes'] ?? 16777216, rejectHardlinks: true }); }
export async function taskInput(file, options) {
  const snapshot = await jsonInput(file, options); const result = await immutableSchema(snapshot.value, SCHEMA, snapshot.sha256, options);
  if (!result.valid) fail('input-shape', 'Unsupported agent-kit task DTO');
  const t = snapshot.value; objectId(t.base); t.paths.forEach(safeMember); t.preservationPaths.forEach(safeMember);
  if (new Set(t.paths).size !== t.paths.length) fail('input-shape', 'Duplicate task members');
  return snapshot;
}
export async function manifestInput(file, kind, options) {
  const snapshot = await jsonInput(file, options); const valid = await immutableSchema(snapshot.value, COMMON_SCHEMA, snapshot.sha256, options);
  if (!valid.valid) fail('input-shape', 'Unsupported versioned manifest');
  if (snapshot.value.kind !== kind) fail('input-shape', 'Unexpected manifest kind');
  if (snapshot.value.artifacts.length > 10000) fail('input-bound', 'Artifact count exceeds bound');
  const members = new Set(); for (const a of snapshot.value.artifacts) { safeMember(a.path); if (members.has(a.path)) fail('input-shape', 'Duplicate artifact member'); members.add(a.path); }
  for (const s of snapshot.value.sources) if (s.kind === 'committed' && !s.commit) fail('input-shape', 'Committed source requires commit identity');
  return snapshot;
}
export function assertIsolated(root, inputs) { if (inputs.some(p => overlaps(p, root) || overlaps(root, p))) fail('unsafe-path', 'Output overlaps protected input'); }
export function artifact(file, identity, role = 'source') { const { bytes, ...value } = file; return { ...value, sourceIdentity: identity, role }; }
export async function workspaceInput(file, options) {
  const snapshot = await manifestInput(file, 'workspace', options); const m = snapshot.value;
  exactKeys(m.data, ['root', 'repo', 'base', 'dependencies', 'excludedState', 'taskHash'], ['createdAt']);
  objectId(m.data.base);
  if (typeof m.data.root !== 'string' || typeof m.data.repo !== 'string' || !/^[a-f0-9]{64}$/.test(m.data.taskHash) || !Array.isArray(m.data.dependencies) || !Array.isArray(m.data.excludedState)) fail('input-shape', 'Unsupported workspace data');
  for (const d of m.data.dependencies) { exactKeys(d, ['path', 'sourcePath', 'sha256', 'length', 'mode']); safeMember(d.path); if (typeof d.sourcePath !== 'string' || !/^[a-f0-9]{64}$/.test(d.sha256) || !Number.isSafeInteger(d.length) || d.length < 0 || !['100644', '100755'].includes(d.mode)) fail('input-shape', 'Unsupported dependency projection'); }
  const paths = [...m.artifacts.map(a => a.path), ...m.data.dependencies.map(d => d.path), 'manifest.json'];
  if (new Set(paths).size !== paths.length || paths.some((a, i) => paths.some((b, j) => i !== j && b.startsWith(`${a}/`)))) fail('input-shape', 'Overlapping workspace members');
  if (m.artifacts.some(a => !a.blob || a.sourceIdentity !== `${m.data.base}:${a.path}`) || m.sources.length !== m.artifacts.length || m.artifacts.some(a => !m.sources.some(s => s.kind === 'committed' && s.commit === m.data.base && s.identity === a.sourceIdentity && s.sha256 === a.sha256))) fail('input-shape', 'Complete committed workspace provenance required');
  return snapshot;
}
export async function workspaceFindings(snapshot, rootOverride) {
  const m = snapshot.value; const root = await canonicalPath(rootOverride ?? m.data.root); const repo = (await repository(m.data.repo)).root; const diagnostics = []; const provenance = [proof(snapshot)];
  const expected = new Map([...m.artifacts, ...m.data.dependencies].map(a => [a.path, a])); let count = 0; let seenManifest = false;
  const walk = async (dir, prefix = '') => {
    for (const name of (await fs.readdir(dir)).sort()) {
      if (++count > 10000) fail('input-bound', 'Workspace entry count exceeds bound');
      const member = `${prefix}${name}`; safeMember(member); const file = path.join(dir, name); const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.nlink > 1)) fail('unsafe-input', 'Workspace aliases or special files unsupported');
      if (stat.isDirectory()) { if (![...expected.keys()].some(p => p.startsWith(`${member}/`))) diagnostics.push({ code: 'extra-directory', path: member }); await walk(file, `${member}/`); continue; }
      if (member === 'manifest.json') { seenManifest = true; const actual = await jsonInput(file); const normalized = value => { const copy = structuredClone(value); delete copy.data?.createdAt; return canonicalJSON(copy); }; if (normalized(actual.value) !== normalized(m)) diagnostics.push({ code: 'manifest-mismatch', path: member }); continue; }
      const a = expected.get(member); if (!a) { diagnostics.push({ code: 'extra-file', path: member }); continue; }
      const actual = await readSnapshot(file, { maxBytes: 67108864, rejectHardlinks: true }); provenance.push(proof(actual));
      if (actual.sha256 !== a.sha256 || actual.length !== a.length || ((actual.mode & 0o111) ? '100755' : '100644') !== a.mode) diagnostics.push({ code: 'content-mismatch', path: member }); expected.delete(member);
    }
  };
  await walk(root); if (!seenManifest) diagnostics.push({ code: 'missing-file', path: 'manifest.json' }); for (const member of expected.keys()) diagnostics.push({ code: 'missing-file', path: member });
  for (const a of m.artifacts) { const source = await committedFile(repo, m.data.base, a.path); if (['blob', 'mode', 'sha256', 'length'].some(k => source[k] !== a[k])) diagnostics.push({ code: 'source-mismatch', path: a.path }); }
  for (const d of m.data.dependencies) { const source = await readSnapshot(d.sourcePath, { maxBytes: 67108864, rejectHardlinks: true }); if (source.sha256 !== d.sha256 || source.length !== d.length || ((source.mode & 0o111) ? '100755' : '100644') !== d.mode) diagnostics.push({ code: 'dependency-mismatch', path: d.path }); }
  return { diagnostics, provenance, root };
}
export function workspaceFacts(m) { return { artifacts: [...m.artifacts].sort((a,b) => a.path.localeCompare(b.path)).map(a => ({ path: a.path, sha256: a.sha256, length: a.length, mode: a.mode, blob: a.blob, sourceIdentity: a.sourceIdentity })), sources: [...m.sources].sort((a,b)=>a.identity.localeCompare(b.identity)), base: m.data.base, dependencies: [...m.data.dependencies].sort((a,b)=>a.path.localeCompare(b.path)), excludedState: m.data.excludedState }; }
export function inputDigest(values) { return sha256(canonicalJSON(values)); }

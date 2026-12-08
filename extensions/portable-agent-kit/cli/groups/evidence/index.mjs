import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJSON, readSnapshot, confinedPath, canonicalPath, fail, canonicalJSON, sha256, envelope, memberPath, LIMITS } from '../../common/core.mjs';
import { validateManifest, createManifest, validateRefMetadata } from '../../common/manifests.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { COMMON_SCHEMA } from '../../common/manifests.mjs';
import { invocation, resultOf, readOptions, readTrackedJSON, proof, gitMode, schemaCheck, filesAt, publishDirectory, unchanged, hasSecret } from './io.mjs';
import { committedBytes, ignoredAt, verifyResolved } from './git.mjs';
export const apiVersion = '1.0.0';
const evidenceSchema = fileURLToPath(new URL('./evidence.schema.json', import.meta.url));
const codeSchema = fileURLToPath(new URL('./code.schema.json', import.meta.url));

async function load(file, kind, options, adapters, track = () => {}) {
  const s = await readTrackedJSON(file, readOptions(options), track); const m = s.value;
  const protectedPaths = [file, ...(options.left ? [options.left] : []), ...(options.right ? [options.right] : []), ...(options['source-root'] ? [options['source-root']] : kind === 'evidence' ? [path.dirname(s.path)] : []), ...(kind === 'code' && typeof m?.data?.repo === 'string' ? [m.data.repo] : []), ...(options['output-root'] ? [options['output-root']] : [])];
  const common = await schemaCheck(m, COMMON_SCHEMA, { options, adapters, inputHashes: [s.sha256], configuration: { group: 'evidence', kind }, protectedPaths });
  if (!common.valid) return { s, m, diagnostics: common.diagnostics, valid: false };
  const structural = await validateManifest(m, { kind }); if (!structural.valid) fail('input-shape', 'Unsupported manifest');
  const domain = await schemaCheck(m.data, kind === 'code' ? codeSchema : evidenceSchema, { options, adapters, inputHashes: [s.sha256], configuration: { group: 'evidence', kind }, protectedPaths });
  if (!domain.valid) fail('input-shape', 'Unsupported evidence domain projection');
  if (new Set(m.sources.map(s => s.identity)).size !== m.sources.length) fail('input-shape', 'Duplicate source identity');
  const sources = new Set(m.sources.map(s => s.identity));
  for (const a of m.artifacts) if (!sources.has(a.sourceIdentity)) fail('input-shape', 'Artifact source identity is undeclared');
  for (const r of m.data.references) validateRefMetadata(r);
  return { s, m, diagnostics: [], valid: true };
}
async function references(m, adapters, options) {
  if (m.data.requestedProof !== 'dereferenced') return m.data.references;
  if (!m.data.references.length) fail('unavailable-proof', 'Requested dereferenced proof has no reference');
  const results = []; for (const r of m.data.references) results.push(await verifyResolved(r.reference, adapters, options)); return results;
}
function inclusion(m) {
  const records = m.data.inclusion; const seen = new Set();
  if (records.length !== m.artifacts.length) fail('input-shape', 'Exact per-artifact inclusion required');
  for (const r of records) {
    memberPath(r.path); if (seen.has(r.path) || !m.artifacts.some(a => a.path === r.path)) fail('input-shape', 'Inclusion differs from artifact allowlist'); seen.add(r.path);
    if (r.path === 'manifest.json' || r.path.split('/').some(p => ['.git', '.hg', '.svn'].includes(p))) fail('unsafe-path', 'Protected evidence member');
    if (r.ignored && !r.includeIgnored) fail('mutation-denied', 'Ignored artifact requires explicit per-artifact inclusion');
    if (r.sensitive && !r.includeSensitive) fail('sensitive-denied', 'Sensitive artifact requires separate explicit inclusion');
  }
  for (const h of m.data.runtimeHashes) if (!m.sources.some(s => s.sha256 === h) && !m.artifacts.some(a => a.sha256 === h)) fail('input-shape', 'Runtime hash claim has no declared identity');
  return new Map(records.map(r => [r.path, r]));
}
async function artifactReads(m, root, options, { pack = false } = {}) {
  const selected = inclusion(m); const snapshots = []; const diagnostics = [];
  let total = 0;
  for (const a of m.artifacts) {
    const r = selected.get(a.path); const actualIgnored = await ignoredAt(root, a.path);
    if (actualIgnored === true && !r.includeIgnored) fail('mutation-denied', 'Repository-ignored artifact requires explicit inclusion');
    let s;
    try { s = await readSnapshot(await confinedPath(root, a.path), readOptions(options)); }
    catch (e) { if (!pack && e.code === 'unreadable-input') { diagnostics.push({ code: 'missing-artifact', path: a.path }); continue; } throw e; }
    total += s.length; if (total > options['max-input-bytes']) fail('input-bound', 'Evidence aggregate exceeds input bound');
    if (hasSecret(s.bytes, a.path) && !r.sensitive) fail('sensitive-denied', 'Undeclared secret-bearing artifact refused');
    snapshots.push(s);
    if (s.sha256 !== a.sha256 || s.length !== a.length || gitMode(s.mode) !== a.mode) diagnostics.push({ code: 'artifact-mismatch', path: a.path, expected: { sha256: a.sha256, length: a.length, mode: a.mode }, actual: { sha256: s.sha256, length: s.length, mode: gitMode(s.mode) } });
  }
  return { snapshots, diagnostics, selected };
}
async function codeProof(r, options, adapters) {
  const { m } = r; const diagnostics = []; const files = [];
  if (!m.artifacts.length) fail('unavailable-proof', 'No exact committed code members declared');
  await canonicalPath(m.data.repo);
  for (const a of m.artifacts.filter(a => a.role === 'code')) {
    const source = m.sources.find(s => s.identity === a.sourceIdentity);
    if (source.kind !== 'committed' || source.commit !== m.data.commit || !a.blob) fail('unavailable-proof', 'Code requires exact committed source proof');
    const p = await committedBytes({ repo: m.data.repo, commit: m.data.commit, ...a }, { maxBytes: options['max-input-bytes'] });
    if (!p.matches) diagnostics.push({ code: 'committed-code-mismatch', path: a.path, actual: p.actual });
    files.push(p);
  }
  if (!files.length) fail('unavailable-proof', 'No code-role members declared');
  const refs = await references(m, adapters, options);
  return { diagnostics, files, refs };
}
export async function execute({ action, options, context }) {
  return resultOf('evidence', action, async track => {
    options = invocation('evidence', action, options, context); const adapters = context.adapters ?? emptyAdapters;
    if (action === 'compare-code') {
      const left = await load(options.left, 'code', options, adapters, track); const right = await load(options.right, 'code', options, adapters, track);
      if (!left.valid || !right.valid) return envelope('evidence', action, { outcome: 'mismatch', diagnostics: [...left.diagnostics, ...right.diagnostics], provenance: [proof(left.s), proof(right.s)] });
      const a = await codeProof(left, options, adapters); const b = await codeProof(right, options, adapters);
      const diagnostics = [...a.diagnostics, ...b.diagnostics]; const differences = [];
      const am = new Map(a.files.map(f => [f.actual.path, f])); const bm = new Map(b.files.map(f => [f.actual.path, f]));
      for (const member of [...new Set([...am.keys(), ...bm.keys()])].sort()) {
        const x = am.get(member); const y = bm.get(member);
        if (!x || !y || x.actual.mode !== y.actual.mode || !x.bytes.equals(y.bytes)) differences.push({ path: member, left: x?.actual ?? null, right: y?.actual ?? null });
      }
      const proseDifferent = (left.m.data.prose ?? '') !== (right.m.data.prose ?? '');
      return envelope('evidence', action, { outcome: diagnostics.length || differences.length ? 'mismatch' : 'success', diagnostics, provenance: [proof(left.s), proof(right.s)], data: { equal: !diagnostics.length && !differences.length, differences, proseDifferent, references: { left: a.refs, right: b.refs }, acceptance: 'not-inferred' } });
    }
    const r = await load(options.manifest, 'evidence', options, adapters, track);
    if (!r.valid) { if (action === 'pack') fail('mutation-denied', 'Invalid evidence manifest denies publication'); return envelope('evidence', action, { outcome: 'mismatch', diagnostics: r.diagnostics, provenance: [proof(r.s)] }); }
    const root = await canonicalPath(action === 'pack' ? options['source-root'] : path.dirname(r.s.path));
    const checked = await artifactReads(r.m, root, options, { pack: action === 'pack' }); const refs = await references(r.m, adapters, options);
    const provenance = [proof(r.s), ...checked.snapshots.map(proof)];
    if (action === 'verify') {
      const files = await filesAt(root); const expected = new Set([path.basename(r.s.path), ...r.m.artifacts.map(a => a.path)]);
      for (const f of files) if (!expected.has(f)) checked.diagnostics.push({ code: 'extra-artifact', path: f });
      for (const r of checked.selected.values()) if (r.sensitive) {
        const stat = await import('node:fs/promises').then(fs => fs.stat(root));
        if (stat.mode & 0o077) checked.diagnostics.push({ code: 'sensitive-root-not-restricted' });
      }
      return envelope('evidence', action, { outcome: checked.diagnostics.length ? 'mismatch' : 'success', diagnostics: checked.diagnostics, provenance, data: { references: refs, axes: r.m.axes, limitations: r.m.data.limitations, artifactCount: r.m.artifacts.length, completeness: checked.diagnostics.length ? 'mismatch' : 'verified-allowlist', sourceClaims: 'recorded-identities-only', acceptance: 'not-inferred' } });
    }
    if (checked.diagnostics.length) fail('mutation-denied', 'Evidence artifact mismatch denies publication');
    const sensitive = [...checked.selected.values()].filter(r => r.sensitive);
    const request = { version: apiVersion, operation: 'evidence pack', manifestSha256: r.s.sha256, artifacts: sensitive.map(record => ({ path: record.path, sha256: r.m.artifacts.find(a => a.path === record.path).sha256 })) };
    if (sensitive.length && await adapters.require('sensitive').authorize({ request, artifacts: request.artifacts }) !== true) fail('sensitive-denied', 'Separate sensitive authorization unavailable');
    const manifest = createManifest('evidence', { sources: r.m.sources, artifacts: r.m.artifacts, axes: r.m.axes, data: r.m.data });
    const files = checked.snapshots.map(s => { const a = r.m.artifacts.find(a => a.path === path.relative(root, s.path).split(path.sep).join('/')); return { path: a.path, bytes: s.bytes, mode: a.mode, sensitive: checked.selected.get(a.path).sensitive }; });
    files.push({ path: 'manifest.json', bytes: Buffer.from(canonicalJSON(manifest) + '\n'), mode: '100644' });
    const publication = await publishDirectory({ group: 'evidence', action, options, adapters, sources: [r.s, ...checked.snapshots], protectedPaths: [root, r.s.path], files, base: r.s.sha256, freshCheck: async () => { await unchanged([r.s, ...checked.snapshots], options); for (const a of r.m.artifacts) if (await ignoredAt(root, a.path) === true && !checked.selected.get(a.path).includeIgnored) fail('mutation-denied', 'Ignored policy changed'); if (sensitive.length && await adapters.require('sensitive').authorize({ request, artifacts: request.artifacts }) !== true) fail('sensitive-denied', 'Sensitive authorization changed'); } });
    return envelope('evidence', action, { provenance, data: { publication, manifestSha256: sha256(canonicalJSON(manifest) + '\n'), references: refs, axes: manifest.axes, artifactCount: manifest.artifacts.length, acceptance: 'not-inferred' } });
  });
}

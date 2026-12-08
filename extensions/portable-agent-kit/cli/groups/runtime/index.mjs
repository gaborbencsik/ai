import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJSON, readSnapshot, confinedPath, canonicalPath, exactKeys, fail, canonicalJSON, sha256, envelope, memberPath, LIMITS } from '../../common/core.mjs';
import { validateManifest, createManifest } from '../../common/manifests.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { readNative } from './native.mjs';
import { invocation, resultOf, readOptions, readTrackedJSON, proof, gitMode, schemaCheck, publishDirectory, unchanged } from '../evidence/io.mjs';
export const apiVersion = '1.0.0';
const schema = fileURLToPath(new URL('./runtime.schema.json', import.meta.url));

async function inspect(manifestPath, rootPath, options, adapters, track = () => {}, additionalProtected = []) {
  const snapshot = await readTrackedJSON(manifestPath, readOptions(options), track);
  const adapted = adapters.has('runtime') ? { manifest: await adapters.require('runtime').readManifest({ path: snapshot.path, snapshot }), inputs: [snapshot], native: false } : await readNative(snapshot, options);
  const m = adapted.manifest; const common = await validateManifest(m, { kind: 'runtime' });
  if (!common.valid) fail('input-shape', 'Runtime adapter returned invalid manifest');
  const checked = await schemaCheck(m.data, schema, { options, adapters, inputHashes: [snapshot.sha256, sha256(canonicalJSON(m.data))], configuration: { group: 'runtime' }, protectedPaths: [manifestPath, rootPath, ...additionalProtected, ...(options['output-root'] ? [options['output-root']] : [])] });
  if (!checked.valid) fail('input-shape', 'Unsupported runtime adapter projection');
  const root = await canonicalPath(rootPath); const diagnostics = []; const live = [];
  if (Number(process.versions.node.split('.')[0]) !== m.data.nodeMajor) fail('unavailable-runtime', 'Node 24 is required');
  for (const member of m.data.directories) {
    memberPath(member); const dir = await confinedPath(root, member); if (!(await fs.lstat(dir)).isDirectory()) fail('unavailable-runtime-dependency', 'Required runtime source directory unavailable');
  }
  for (const member of m.data.modules) {
    memberPath(member); const s = await readSnapshot(await confinedPath(root, member), readOptions(options)); live.push(s);
  }
  const sourceIds = new Set(m.sources.map(s => s.identity));
  for (const a of m.artifacts) {
    if (!sourceIds.has(a.sourceIdentity)) fail('input-shape', 'Artifact source identity is undeclared');
    const s = await readSnapshot(await confinedPath(root, a.path), readOptions(options)); live.push(s);
    if (s.sha256 !== a.sha256 || s.length !== a.length || gitMode(s.mode) !== a.mode) diagnostics.push({ code: 'stale-runtime-hash', path: a.path, expected: { sha256: a.sha256, length: a.length, mode: a.mode }, actual: { sha256: s.sha256, length: s.length, mode: gitMode(s.mode) } });
  }
  const claims = { schemaConformance: 'verified-projection', runtimeIdentity: diagnostics.length ? 'mismatch' : 'verified-declared-hashes', pinnedSourceCorrespondence: 'declared-pins-only', reproducibleBuild: 'unproven', snapshotSelection: 'unauthenticated', artifactModes: adapted.native ? 'observed-unpinned' : 'verified-declared-modes' };
  return { snapshot, manifest: m, inputs: adapted.inputs, live, root, diagnostics, claims, cache: checked.cache };
}
export async function execute({ action, options, context }) {
  return resultOf('runtime', action, async track => {
    options = invocation('runtime', action, options, context); const adapters = context.adapters ?? emptyAdapters;
    if (action === 'locate') {
      const input = await readTrackedJSON(options.input, readOptions(options), track); const v = input.value;
      exactKeys(v, ['version', 'manifestSha256', 'candidates']);
      if (v.version !== apiVersion || !/^[a-f0-9]{64}$/.test(v.manifestSha256) || !Array.isArray(v.candidates) || !v.candidates.length || v.candidates.length > LIMITS.files) fail('input-shape', 'Unsupported explicit runtime candidates');
      const matches = []; const seen = new Set(); const observations = [];
      for (const c of v.candidates) {
        exactKeys(c, ['root', 'manifest']); const root = await canonicalPath(c.root); if (seen.has(root)) fail('input-shape', 'Duplicate runtime root'); seen.add(root);
        const manifestPath = await confinedPath(root, memberPath(c.manifest)); const s = await readJSON(manifestPath, readOptions(options)); observations.push(proof(s));
        if (s.sha256 !== v.manifestSha256) continue;
        const inspected = await inspect(manifestPath, root, options, adapters, track, [input.path, ...v.candidates.map(c => c.root)]);
        if (!inspected.diagnostics.length) matches.push({ root, manifestSha256: s.sha256, capturedNode: inspected.manifest.data.capturedNode, coverage: inspected.manifest.data.coverage });
      }
      if (matches.length !== 1) fail(matches.length ? 'runtime-ambiguous' : 'runtime-not-found', 'Exactly one verified explicit runtime candidate is required');
      return envelope('runtime', action, { provenance: [proof(input), ...observations], data: { match: matches[0], search: 'explicit-local-only' } });
    }
    const r = await inspect(options.manifest, options['runtime-root'], options, adapters, track);
    const provenance = [...r.inputs, ...r.live].map(proof);
    if (r.diagnostics.length) {
      if (options['output-root']) fail('mutation-denied', 'Runtime mismatch denies persisted attestation');
      return envelope('runtime', action, { outcome: 'mismatch', diagnostics: r.diagnostics, provenance, data: { claims: r.claims, axes: r.manifest.axes } });
    }
    if (action === 'attest' && r.manifest.data.requestedProof === 'reproducible-build') {
      const receipt = r.manifest.data.buildReceipt;
      if (!receipt || !adapters.has('runtime')) fail('unavailable-proof', 'Independent build proof unavailable; weak hash attestation remains distinct');
      const supplied = await adapters.require('runtime').verifyBuildReceipt({ receipt, sourceHashes: r.manifest.sources.map(s => s.sha256), runtimeHashes: r.manifest.artifacts.map(a => a.sha256) });
      if (supplied !== true) return envelope('runtime', action, { outcome: 'mismatch', diagnostics: [{ code: 'build-proof-mismatch' }], provenance, data: { claims: r.claims, axes: r.manifest.axes } });
      r.claims.reproducibleBuild = 'verified-by-trusted-provider';
    }
    const data = { claims: r.claims, capturedNode: r.manifest.data.capturedNode, currentNode: process.version, base: r.manifest.data.base, specforge: r.manifest.data.specforge, coverage: 'partial', reuse: r.manifest.data.reuse, cache: r.cache, axes: r.manifest.axes, artifactCount: r.manifest.artifacts.length };
    if (action === 'check') return envelope('runtime', action, { provenance, data });
    const attestation = createManifest('attestation', { sources: r.manifest.sources, artifacts: r.manifest.artifacts, axes: r.manifest.axes, data });
    let publication = null;
    if (options['output-root']) publication = await publishDirectory({ group: 'runtime', action, options, adapters, sources: r.inputs, protectedPaths: [r.root, options.manifest], files: [{ path: 'attestation.json', bytes: Buffer.from(canonicalJSON(attestation) + '\n'), mode: '100644' }], base: r.manifest.data.base, freshCheck: () => unchanged([...r.inputs, ...r.live], options) });
    return envelope('runtime', action, { provenance, data: { attestation, publication } });
  });
}

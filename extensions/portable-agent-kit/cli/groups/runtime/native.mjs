import path from 'node:path';
import { readJSON, readSnapshot, confinedPath, fail, memberPath, sha256, exactKeys, LIMITS } from '../../common/core.mjs';
import { createManifest } from '../../common/manifests.mjs';
import { readOptions, gitMode } from '../evidence/io.mjs';

// Explicit historical local format identity; these bytes do not authenticate snapshot selection.
export const NATIVE_PINS = Object.freeze({
  'runtime-provenance.json': 'c264586869e76aecc1fee7a955ae64c1be2cada5425f38b51645ec4f1d669a53',
  'asset-manifest.json': '946296de5cffba0b9380b5ee88814f15544e0267a7cd08c924177d4f218e4fe4',
  'build-reuse.json': 'c96119d64d9857558145c1ae63cf922b0f0d00db62a3fe848ed31d12b3e201e5',
  'SHA256SUMS': 'bb5c7e21da49bd1c7633ffed6ea8d51fd5c7f0fd238650828693a2081e728738'
});
export async function readNative(snapshot, options) {
  if (snapshot.sha256 !== NATIVE_PINS['runtime-provenance.json']) fail('unavailable-adapter', 'Only the explicitly pinned native runtime capture is supported without a trusted runtime provider');
  const root = path.dirname(snapshot.path); const inputs = [snapshot];
  for (const name of ['asset-manifest.json', 'build-reuse.json', 'SHA256SUMS']) {
    const s = name === 'SHA256SUMS' ? await readSnapshot(await confinedPath(root, name), readOptions(options)) : await readJSON(await confinedPath(root, name), readOptions(options));
    if (s.sha256 !== NATIVE_PINS[name]) fail('unsupported-runtime-capture', 'Native companion identity differs'); inputs.push(s);
  }
  const [raw, assets, reuse, sums] = inputs; const p = raw.value;
  if (p.node !== 'v24.14.1' || p.base !== 'd406f9553b92980768ccfe37febbf071083c4303' || p.specforge !== 'b5d45ee98ac5c24df965ab991fa14f4da033f2b0') fail('unsupported-runtime-capture', 'Native capture pins differ');
  const entries = new Map();
  for (const line of sums.bytes.toString('utf8').trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line); if (!match) fail('input-shape', 'Invalid native checksum member'); memberPath(match[2]); if (entries.has(match[2])) fail('input-shape', 'Duplicate native member'); entries.set(match[2], match[1]);
  }
  const artifacts = [...entries].filter(([name]) => name.startsWith('repo/tools/specforge/packages/') && name.includes('/dist/')).map(([name, hash]) => ({ path: name, sha256: hash, length: null, mode: '100644', role: 'runtime', sourceIdentity: 'runtime-provenance.json' }));
  for (const a of assets.value) {
    exactKeys(a, ['url', 'finalURL', 'bytes', 'sha256', 'status']);
    if (a.finalURL !== a.url || Number(a.status) !== 200 || !Number.isSafeInteger(a.bytes) || !/^[a-f0-9]{64}$/.test(a.sha256)) fail('input-shape', 'Invalid captured asset');
    const name = a.url.endsWith('/js/app.js') ? 'assets/app.js' : a.url.endsWith('/css/app.css') ? 'assets/app.css' : `assets/${sha256(a.url)}.bytes`;
    artifacts.push({ path: name, sha256: a.sha256, length: a.bytes, mode: '100644', role: 'asset', sourceIdentity: 'runtime-provenance.json' });
  }
  if (artifacts.length > LIMITS.files) fail('input-bound', 'Native capture count exceeds bound');
  // Native checksums omit lengths/modes. Record observed metadata, never substitute observed hashes for pins.
  for (const a of artifacts) {
    const observed = await readSnapshot(await confinedPath(root, a.path), readOptions(options));
    if (a.length === null) a.length = observed.length;
    a.mode = gitMode(observed.mode);
  }
  const directories = [...new Set(artifacts.filter(a => a.role === 'runtime').map(a => a.path.split('/dist/')[0] + '/src'))];
  const data = { adapter: 'local-runtime-v1', nodeMajor: 24, capturedNode: p.node, base: p.base, specforge: p.specforge, directories, modules: [], coverage: 'partial', reuse: reuse.value.map(r => ({ package: r.package, pinnedSourceEqualsCurrent: r.pinnedSourceEqualsCurrent, sourceDiffBytes: r.sourceDiffBytes })), references: [], requestedProof: 'hash', buildReceipt: null };
  return { manifest: createManifest('runtime', { sources: inputs.map(s => ({ identity: path.basename(s.path), sha256: s.sha256, kind: 'snapshot' })), artifacts, data }), inputs, native: true };
}

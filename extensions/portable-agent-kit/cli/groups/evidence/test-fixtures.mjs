// TEST-ONLY trusted in-process providers and disposable fixtures. Never production authority.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAdapters } from '../../common/adapters.mjs';
import { canonicalJSON, sha256, canonicalPath } from '../../common/core.mjs';
import { createManifest } from '../../common/manifests.mjs';
export const CLI = fileURLToPath(new URL('../../agent-kit', import.meta.url));
export async function fixture(t) { const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-fixture-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
export async function json(root, name, value) { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, canonicalJSON(value) + '\n'); return file; }
export function authority(root, controls = {}) {
  const held = new Set(); let checks = 0;
  return { version: '1.0.0', identity: 'synthetic-test-authority-only',
    async authenticate({ locator, request }) { if (locator !== 'fixture-approval' || request.paths.some(p => !p.startsWith(root + path.sep))) return null; return { fixture: root, operationId: request.operationId }; },
    async acquire({ request }) { const lease = Symbol(); held.add(lease); controls.request = request; return lease; },
    async assertHeld({ lease }) { checks++; if (controls.atCheck) await controls.atCheck(checks); return held.has(lease) && !(controls.revokeAt && checks >= controls.revokeAt); },
    async release({ lease }) { held.delete(lease); }
  };
}
export const runtimeProvider = () => ({ version: '1.0.0', identity: 'synthetic-runtime-contract-only', async readManifest({ snapshot }) { return snapshot.value; }, async verifyBuildReceipt({ receipt, sourceHashes, runtimeHashes }) { return receipt?.testOnly === true && canonicalJSON(receipt.sourceHashes) === canonicalJSON(sourceHashes) && canonicalJSON(receipt.runtimeHashes) === canonicalJSON(runtimeHashes); } });
export function providers(root, extras = {}, controls) { return createAdapters({ authorization: authority(root, controls), ...extras }); }
export const context = adapters => ({ apiVersion: '1.0.0', adapters });
export function child(args) { const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 15000, maxBuffer: 1048576 }); if (r.error) throw r.error; return { status: r.status, result: JSON.parse(r.stdout), stderr: r.stderr }; }
export function hostChild(root, args) { const script = fileURLToPath(new URL('./test-child.mjs', import.meta.url)); const r = spawnSync(process.execPath, [script, root, ...args], { encoding: 'utf8', timeout: 15000, maxBuffer: 1048576 }); if (r.error) throw r.error; return { status: r.status, result: JSON.parse(r.stdout), stderr: r.stderr }; }
export const gitFixture = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } }).trim();
export async function codeFixture(root) {
  const repo = path.join(root, 'repo'); await fs.mkdir(repo); gitFixture(repo, ['init', '-q']);
  await fs.writeFile(path.join(repo, 'a.mjs'), 'export const value = 1;\n'); await fs.writeFile(path.join(repo, 'b.mjs'), 'export const other = 2;\n');
  gitFixture(repo, ['add', 'a.mjs', 'b.mjs']); gitFixture(repo, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture']);
  const commit = gitFixture(repo, ['rev-parse', 'HEAD']);
  const artifacts = [];
  for (const member of ['a.mjs', 'b.mjs']) { const bytes = await fs.readFile(path.join(repo, member)); const blob = gitFixture(repo, ['rev-parse', `${commit}:${member}`]); artifacts.push({ path: member, sha256: sha256(bytes), length: bytes.length, mode: '100644', role: 'code', sourceIdentity: 'fixture-commit', blob }); }
  return createManifest('code', { sources: [{ identity: 'fixture-commit', sha256: sha256(commit), kind: 'committed', commit }], artifacts, data: { adapter: 'committed-code-v1', repo, commit, references: [], requestedProof: 'metadata', prose: 'reviewed' } });
}
export async function evidenceFixture(root, { secret = false, ignored = false } = {}) {
  const sourceRoot = path.join(root, 'source'); await fs.mkdir(sourceRoot);
  const bytes = Buffer.from(secret ? 'password=sentinel-private\n' : 'nonsensitive fixture report\n'); await fs.writeFile(path.join(sourceRoot, 'report.txt'), bytes);
  const manifest = createManifest('evidence', { sources: [{ identity: 'synthetic-report', sha256: sha256(bytes), kind: 'synthetic' }], artifacts: [{ path: 'report.txt', sha256: sha256(bytes), length: bytes.length, mode: '100644', role: 'report', sourceIdentity: 'synthetic-report' }], data: { adapter: 'explicit-evidence-v1', inclusion: [{ path: 'report.txt', ignored, includeIgnored: ignored, sensitive: secret, includeSensitive: secret }], references: [{ reference: 'result:discover-opencli-contract#1', resolution: 'unresolved' }], requestedProof: 'metadata', limitations: ['Synthetic evidence, not scenario acceptance.'], runtimeHashes: [] } });
  return { sourceRoot, manifest, input: await json(root, 'inclusion.json', manifest), output: path.join(root, 'pack') };
}

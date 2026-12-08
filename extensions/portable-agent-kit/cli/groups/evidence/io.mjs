import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { canonicalPath, assertWritePath, confinedPath, overlaps, readSnapshot, readJSON, canonicalJSON, sha256, fail, KitError, envelope, LIMITS, memberPath, redact } from '../../common/core.mjs';
import { withMutation, emptyAdapters, MutationCleanupError, mutationCleanupDiagnostic } from '../../common/adapters.mjs';
import { validateSchema, immutableKey, cacheRecord, inspectCache, validatorDependencies } from '../../common/validation.mjs';
import { parseInvocation } from '../../common/commands.mjs';

export const proof = s => ({ path: s.path, sha256: s.sha256, length: s.length });
export const readOptions = options => ({ maxBytes: options['max-input-bytes'] ?? LIMITS.inputBytes, rejectHardlinks: true });
export const gitMode = mode => mode & 0o111 ? '100755' : '100644';
export async function readTrackedJSON(file, options, track) {
  const snapshot = await readSnapshot(file, options); track(snapshot);
  let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes)); } catch { fail('invalid-json', 'Input is not valid UTF-8 JSON'); }
  return { ...snapshot, value };
}
export function invocation(group, action, options, context) {
  if (context?.apiVersion !== '1.0.0') fail('group-contract', 'Unsupported context version');
  const args = [group, action];
  for (const [key, value] of Object.entries(options ?? {})) {
    if (key === 'allow-write') { if (value !== true) fail('invalid-usage', 'Write flag must be true'); args.push('--allow-write'); }
    else { if (!['string', 'number'].includes(typeof value)) fail('invalid-usage', 'Unsupported option type'); args.push(`--${key}`, String(value)); }
  }
  return parseInvocation(args).options;
}
// Private, invocation-bound completion provenance. Providers cannot mint this marker.
const mutationScope = new AsyncLocalStorage();
const localCleanupResults = new WeakMap();
async function withLocalMutation({ publish, ...guard }) {
  const scope = mutationScope.getStore(); let completedResult;
  try {
    return await withMutation({ ...guard, publish: async context => { completedResult = await publish(context); return completedResult; } });
  } catch (error) {
    if (error instanceof MutationCleanupError) {
      // Reject reuse in this invocation without consuming a different invocation's pending receipt.
      if (localCleanupResults.get(error)?.scope === scope) localCleanupResults.delete(error);
      if (scope !== undefined && completedResult !== undefined && error.completedResult === completedResult) localCleanupResults.set(error, { scope, completedResult });
    }
    throw error;
  }
}
export async function resultOf(group, action, body) {
  const scope = Symbol('local-mutation-completion');
  return mutationScope.run(scope, async () => {
    const provenance = []; const track = snapshot => { provenance.push(proof(snapshot)); return snapshot; };
    try { return await body(track); }
    catch (e) {
      const cleanup = mutationCleanupDiagnostic(e); let data = null;
      if (e instanceof MutationCleanupError) {
        const local = localCleanupResults.get(e);
        // Exact identity and this invocation's successful callback precede DTO projection.
        const completed = local?.scope === scope && e.completedResult === local.completedResult ? local.completedResult : null;
        if (local?.scope === scope) localCleanupResults.delete(e);
        if (completed && Object.keys(completed).sort().join(',') === 'published,requestHash,root,verified' && typeof completed.root === 'string' && /^[a-f0-9]{64}$/.test(completed.requestHash) && completed.published === true && completed.verified === true) data = { publication: { root: completed.root, requestHash: completed.requestHash, published: true, verified: true } };
        if (completed && Object.keys(completed).sort().join(',') === 'cacheFile,cacheRoot,key,persisted,sha256,verified' && typeof completed.cacheFile === 'string' && typeof completed.cacheRoot === 'string' && /^[a-f0-9]{64}$/.test(completed.key) && /^[a-f0-9]{64}$/.test(completed.sha256) && completed.persisted === true && completed.verified === true) data = { cachePersistence: { cacheFile: completed.cacheFile, cacheRoot: completed.cacheRoot, key: completed.key, sha256: completed.sha256, persisted: true, verified: true } };
      }
      const primary = e instanceof MutationCleanupError ? cleanup : { code: e instanceof KitError ? e.code : 'execution-failed', message: e instanceof KitError ? e.message : 'Operation failed; raw error content withheld' };
      return envelope(group, action, { outcome: cleanup ? 'denied' : e instanceof KitError && e.exitCode === 1 ? 'mismatch' : e instanceof KitError && ['mutation-denied', 'recovery-required', 'sensitive-denied'].includes(e.code) ? 'denied' : 'unavailable', diagnostics: [primary, ...(cleanup && primary.code !== cleanup.code ? [cleanup] : [])], provenance, data });
    }
  });
}
export async function filesAt(root) {
  const base = await canonicalPath(root); const result = []; let visited = 0;
  async function visit(dir, prefix) {
    if (prefix.split('/').length > 128) fail('input-bound', 'Evidence directory depth exceeds bound');
    const entries = await fs.readdir(dir, { withFileTypes: true }); visited += entries.length;
    if (visited > LIMITS.files) fail('input-bound', 'Artifact count exceeds bound');
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const member = prefix + entry.name; memberPath(member);
      const file = await confinedPath(base, member);
      if (entry.isDirectory()) await visit(file, member + '/');
      else if (entry.isFile()) result.push(member);
      else fail('unsafe-input', 'Only regular evidence artifacts supported');
    }
  }
  await visit(base, ''); return result;
}
async function exists(file) {
  try { await fs.lstat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
async function syncDir(dir) { const h = await fs.open(dir, constants.O_RDONLY); try { await h.sync(); } finally { await h.close(); } }
export async function publishDirectory({ group, action, options, adapters = emptyAdapters, sources, protectedPaths, files, base, freshCheck }) {
  const root = await assertWritePath(options['output-root']); const parent = await canonicalPath(path.dirname(root));
  if (await exists(root)) fail('mutation-denied', 'Output root must be absent; existing state is never replaced');
  const temporary = await assertWritePath(path.join(parent, `.agent-kit-${randomUUID()}`));
  const request = { version: '1.0.0', operationId: sha256(canonicalJSON({ group, action, root, hashes: sources.map(s => s.sha256), files: files.map(f => ({ path: f.path, sha256: sha256(f.bytes) })) })), operation: `${group} ${action}`, paths: [root, temporary], base, inputHashes: sources.map(s => s.sha256), purpose: 'publication' };
  return withLocalMutation({ options, request, adapters, protectedPaths,
    freshCheck: async () => { if (await exists(root)) fail('mutation-denied', 'Output root changed'); await freshCheck(); },
    publish: async ({ assertHeld, approval }) => {
      let published = false;
      await assertHeld(); await assertWritePath(temporary); await canonicalPath(parent); await fs.mkdir(temporary, { mode: 0o700 });
      const created = await fs.lstat(temporary, { bigint: true });
      const assertStaging = async () => { await assertWritePath(temporary); const current = await fs.lstat(temporary, { bigint: true }); if (!current.isDirectory() || current.dev !== created.dev || current.ino !== created.ino) fail('recovery-required', 'Staging identity changed; no cleanup or publication attempted'); };
      try {
        for (const f of files) {
          const destination = path.join(temporary, memberPath(f.path)); await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
          const h = await fs.open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, f.mode === '100755' ? 0o755 : 0o644);
          try { await h.writeFile(f.bytes); await h.chmod(f.mode === '100755' ? 0o755 : 0o644); await h.sync(); } finally { await h.close(); }
        }
        if (files.some(f => f.sensitive)) {
          const provider = adapters.require('sensitive');
          if (await provider.restrict({ root: temporary, artifacts: files.map(f => ({ path: f.path, sensitive: !!f.sensitive })), approval }) !== true) fail('sensitive-denied', 'Restricted handling unavailable');
        }
        // All parent directories of candidates are durable before the single root replacement.
        const dirs = new Set([temporary]); for (const f of files) { let d = path.dirname(path.join(temporary, f.path)); while (overlaps(temporary, d)) { dirs.add(d); if (d === temporary) break; d = path.dirname(d); } }
        for (const d of dirs) await syncDir(d);
        await freshCheck(); await assertHeld(); await assertStaging(); await assertWritePath(root); await canonicalPath(parent);
        if (await exists(root)) fail('mutation-denied', 'Output root changed before publication');
        await fs.rename(temporary, root); published = true; await syncDir(parent);
        for (const f of files) { await assertHeld(); const s = await readSnapshot(await confinedPath(root, f.path), { maxBytes: Math.max(1, f.bytes.length), rejectHardlinks: true }); if (s.sha256 !== sha256(f.bytes) || gitMode(s.mode) !== f.mode) fail('recovery-required', 'Published readback differs'); }
        return Object.freeze({ root, requestHash: sha256(canonicalJSON(request)), published: true, verified: true });
      } finally { if (!published) { await assertHeld(); await assertStaging(); await fs.rm(temporary, { recursive: true, force: true }); } }
    }
  });
}
export async function unchanged(snapshots, options) {
  for (const old of snapshots) { const now = await readSnapshot(old.path, readOptions(options)); if (now.sha256 !== old.sha256 || now.identity !== old.identity) fail('mutation-denied', 'Source changed before publication'); }
}
export async function schemaCheck(value, schemaPath, { options, adapters = emptyAdapters, inputHashes, configuration = {}, protectedPaths = [] }) {
  const schema = await readJSON(schemaPath);
  const { validatorVersion } = validatorDependencies();
  const descriptor = { version: '1.0.0', inputHashes, schemaHashes: [schema.sha256], validator: { identity: 'Ajv2020-strict-ajv-formats', version: validatorVersion }, configuration: { version: '1.0.0', value: { ...configuration, strict: true, allErrors: true, unicodeRegExp: false } } };
  const key = immutableKey(descriptor); let diagnostic = 'cache-disabled';
  if (options['cache-root']) {
    const root = await assertWritePath(options['cache-root']); const file = path.join(root, `${key}.json`);
    const protectedRoots = await Promise.all([schemaPath, ...protectedPaths].map(p => canonicalPath(p, { allowMissing: true })));
    if (protectedRoots.some(p => overlaps(root, p) || overlaps(p, root))) fail('mutation-denied', 'Cache root overlaps protected action state');
    await canonicalPath(path.dirname(root));
    if (await exists(file)) {
      try {
        const record = await readJSON(file, readOptions(options)); const hit = inspectCache(record.value, descriptor);
        if (hit.hit) return { ...hit.findings, schemaSha256: schema.sha256, cache: 'verified-hit' };
        diagnostic = hit.diagnostic;
      } catch (e) {
        if (e.code === 'invalid-json') diagnostic = 'cache-miss-invalid-record';
        else if (e.code === 'input-bound') diagnostic = 'cache-miss-oversized-record';
        else throw e; // Unsafe aliases/paths are never cache misses.
      }
    } else diagnostic = 'cache-miss';
  }
  const checked = await validateSchema(value, schemaPath, { expectedHash: schema.sha256 });
  if (options['cache-root']) {
    const root = await assertWritePath(options['cache-root']); const file = path.join(root, `${key}.json`);
    // Corrupt records are diagnosed, never overwritten. A new immutable key can be published.
    if (!(await exists(file))) {
      const request = { version: '1.0.0', operationId: key, operation: 'immutable-validation-cache', paths: [root], base: key, inputHashes, purpose: 'cache' };
      const bytes = Buffer.from(canonicalJSON(cacheRecord(descriptor, { valid: checked.valid, diagnostics: checked.diagnostics })) + '\n');
      await withLocalMutation({ options, request, adapters, protectedPaths: [schemaPath, ...protectedPaths], freshCheck: async () => { if ((await readJSON(schemaPath)).sha256 !== schema.sha256) fail('mutation-denied', 'Schema changed'); }, publish: async ({ assertHeld }) => {
        await assertHeld(); await assertWritePath(root); await canonicalPath(path.dirname(root)); if (!(await exists(root))) await fs.mkdir(root, { mode: 0o700 }); await canonicalPath(root);
        await assertHeld(); const h = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); } await syncDir(root);
        await assertHeld(); if ((await readSnapshot(file)).sha256 !== sha256(bytes)) fail('recovery-required', 'Cache readback differs');
        return Object.freeze({ cacheRoot: root, cacheFile: file, key, sha256: sha256(bytes), persisted: true, verified: true });
      } });
    }
  }
  return { ...checked, cache: diagnostic };
}
export function hasSecret(bytes, member) {
  if (/(?:^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|credentials(?:\..*)?)$/i.test(member)) return true;
  const text = bytes.toString('utf8'); return canonicalJSON(redact(text)) !== canonicalJSON(text);
}

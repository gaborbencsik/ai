import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KitError, canonicalJSON, canonicalPath, assertWritePath, readSnapshot, readJSON, sha256, fail, overlaps } from '../../common/core.mjs';
import { immutableKey, cacheRecord, inspectCache, validateSchema, validatorDependencies } from '../../common/validation.mjs';
import { withMutationResult, cleanupDiagnostics } from './mutation-result.mjs';

// Internal options key, never a CLI plugin/authority capability or a module-global cache.
export const VALIDATION_CACHE = Symbol('immutable-schema-cache');
const RECORD_LIMIT = 1048576;
const toolRoot = fileURLToPath(new URL('../../', import.meta.url));
const supportMembers = ['common/core.mjs', 'common/validation.mjs', 'common/manifests.mjs', 'groups/workspace/cache.mjs', 'groups/workspace/contracts.mjs', 'groups/delivery/contracts.mjs'];
const schemaMembers = ['schemas/common.schema.json', 'groups/workspace/schema.json', 'groups/delivery/schema.json'];
const identity = stat => `${stat.dev}:${stat.ino}:${stat.mode}`;
const bytesProof = snapshot => ({ path: snapshot.path, sha256: snapshot.sha256, length: snapshot.length });
const recordMetadataIdentity = stat => Object.fromEntries(['dev', 'ino', 'size', 'mode', 'mtimeNs', 'ctimeNs'].map(key => [key, stat[key].toString()]));

export async function immutableSchema(value, schemaPath, inputHash, options = {}) {
  const cache = options[VALIDATION_CACHE];
  return cache ? cache.validate(value, schemaPath, inputHash) : validateSchema(value, schemaPath);
}

async function existingRecord(target) {
  const canonical = await canonicalPath(target, { allowMissing: true });
  let stat; try { stat = await fs.lstat(canonical, { bigint: true }); } catch (e) { if (e.code === 'ENOENT') return { present: false }; throw e; }
  if (!stat.isFile() || stat.nlink > 1n) fail('unsafe-input', 'Cache input must be an unaliased regular file');
  if (stat.size > BigInt(RECORD_LIMIT)) {
    // Oversized corruption is never read or hashed. This identity is metadata, not content proof.
    await canonicalPath(canonical); const live = await fs.lstat(canonical, { bigint: true });
    if (!live.isFile() || live.nlink > 1n) fail('unsafe-input', 'Cache input must be an unaliased regular file');
    await canonicalPath(canonical);
    if (canonicalJSON(recordMetadataIdentity(stat)) !== canonicalJSON(recordMetadataIdentity(live))) fail('input-changed', 'Oversized cache metadata changed during inspection');
    return { present: true, oversized: true, metadata: { path: canonical, length: live.size.toString(), mode: Number(live.mode & 0o777n), identityKind: 'metadata', contentHash: 'not-read', metadataIdentity: recordMetadataIdentity(live) }, record: null };
  }
  const snapshot = await readSnapshot(canonical, { maxBytes: RECORD_LIMIT, rejectHardlinks: true });
  let record; try { record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes)); } catch { record = null; }
  return { present: true, oversized: false, snapshot, record };
}
function sameRecordIdentity(before, after) {
  if (before.present !== after.present) return false;
  if (!before.present) return true;
  if (before.oversized !== after.oversized) return false;
  return before.oversized ? canonicalJSON(before.metadata.metadataIdentity) === canonicalJSON(after.metadata.metadataIdentity) : before.snapshot.sha256 === after.snapshot.sha256;
}

export async function createValidationCache({ group, action, options, adapters, configuration = { version: '1.0.0', value: {} }, schemaPaths = schemaMembers.map(member => path.join(toolRoot, member)) }) {
  if (!options['cache-root']) return null;
  const root = await canonicalPath(options['cache-root']); await assertWritePath(root);
  const rootStat = await fs.lstat(root, { bigint: true }); if (!rootStat.isDirectory()) fail('unsafe-path', 'Cache root must be an existing isolated directory');
  const protectedPaths = new Set([toolRoot]); const inputs = new Map(); const support = new Map(); const schemas = new Map(); const entries = new Map();
  const protect = async p => {
    if (typeof p !== 'string' || !p) return;
    const canonical = await canonicalPath(p, { allowMissing: true });
    if (overlaps(root, canonical) || overlaps(canonical, root)) fail('mutation-denied', 'Cache root overlaps protected source, repository or output');
    protectedPaths.add(canonical);
  };
  await protect(toolRoot);
  for (const name of ['repo', 'source-root', 'output-root']) await protect(options[name]);
  const addInput = async file => {
    const snapshot = await readJSON(file, { maxBytes: options['max-input-bytes'] ?? 16777216, rejectHardlinks: true });
    await protect(snapshot.path); inputs.set(snapshot.path, snapshot);
    const data = snapshot.value?.data;
    for (const p of [data?.repo, data?.root, ...(Array.isArray(data?.dependencies) ? data.dependencies.map(d => d?.sourcePath) : [])]) await protect(p);
    return snapshot;
  };
  for (const name of ['task', 'manifest', 'left', 'right', 'candidate']) if (options[name]) await addInput(options[name]);
  // Prepared receipts reference exact persisted input copies. They are immutable validation inputs, not live Git checks.
  for (const snapshot of [...inputs.values()]) if (['prepared', 'delivery'].includes(snapshot.value?.kind) && typeof snapshot.value.data?.root === 'string') {
    await addInput(path.join(snapshot.value.data.root, 'task.json'));
    await addInput(path.join(snapshot.value.data.root, 'candidate.json'));
  }
  const addSupport = async file => { const snapshot = await readSnapshot(file, { rejectHardlinks: true }); await protect(snapshot.path); support.set(snapshot.path, snapshot); return snapshot; };
  for (const member of supportMembers) await addSupport(path.join(toolRoot, member));
  for (const file of schemaPaths) { const snapshot = await addSupport(file); schemas.set(snapshot.path, snapshot); }
  const dependencies = validatorDependencies();
  const ajvPackage = await addSupport(dependencies.ajvPackagePath);
  const formatsPackage = await addSupport(dependencies.formatsPackagePath);
  const ajvCode = await addSupport(dependencies.ajvCodePath);
  const formatsCode = await addSupport(dependencies.formatsPath);
  const ajvVersion = JSON.parse(ajvPackage.bytes).version; const formatsVersion = JSON.parse(formatsPackage.bytes).version;
  const validator = { identity: `Ajv2020:${ajvCode.sha256};ajv-formats:${formatsCode.sha256}`, version: `ajv:${ajvVersion};ajv-formats:${formatsVersion};node:${process.versions.node}` };
  const inputHashes = [...inputs.values()].map(s => s.sha256);
  const allowedHashes = new Set(inputHashes);
  const bases = [...new Set([...inputs.values()].map(s => s.value.base ?? s.value.data?.base).filter(b => typeof b === 'string' && b))];
  const base = bases.length === 1 ? bases[0] : `immutable:${sha256(canonicalJSON(inputHashes))}`;
  const config = { version: configuration.version, value: { settings: { strict: true, unicodeRegExp: false, projection: 'schema-only' }, application: configuration.value, implementationHashes: [...support.values()].filter(s => !schemas.has(s.path)).map(s => s.sha256) } };
  const request = { version: '1.0.0', operationId: sha256(canonicalJSON({ group, action, root, inputHashes, config })), operation: `${group}.${action}.cache`, paths: [root], base, inputHashes: [...inputHashes, ...[...support.values()].map(s => s.sha256)], purpose: 'cache' };
  const freshInputs = async () => {
    await canonicalPath(root); if (identity(await fs.lstat(root, { bigint: true })) !== identity(rootStat)) fail('mutation-denied', 'Cache root identity changed');
    for (const s of [...inputs.values(), ...support.values()]) if ((await readSnapshot(s.path, { maxBytes: Math.max(s.length, 1), rejectHardlinks: true })).sha256 !== s.sha256) fail('mutation-denied', 'Cache validation input changed');
  };
  const freshRecords = async () => {
    for (const e of entries.values()) { const actual = await existingRecord(e.target); if (!sameRecordIdentity(e.original, actual)) fail('mutation-denied', 'Cache entry changed under coordination'); }
  };
  const cache = {
    async validate(value, schemaPath, inputHash) {
      const canonical = await canonicalPath(schemaPath); const schema = schemas.get(canonical);
      // Undeclared schemas and unbound/generated input hashes are never admitted to this operation's cache.
      if (!schema || !allowedHashes.has(inputHash)) return validateSchema(value, canonical);
      if ((await readSnapshot(canonical)).sha256 !== schema.sha256) fail('mutation-denied', 'Schema changed during cached validation');
      const descriptor = { version: '1.0.0', inputHashes: [inputHash, sha256(canonicalJSON(value))], schemaHashes: [schema.sha256], validator, configuration: config };
      const key = immutableKey(descriptor); if (entries.has(key)) return structuredClone(entries.get(key).findings);
      if (entries.size >= 10000) fail('input-bound', 'Immutable cache entry count exceeds bound');
      const target = await assertWritePath(path.join(root, `${key}.json`)); const original = await existingRecord(target);
      const inspected = original.oversized ? { hit: false, diagnostic: 'cache-miss-oversized' } : original.present ? inspectCache(original.record, descriptor) : { hit: false, diagnostic: 'cache-miss-absent' };
      const result = inspected.hit ? inspected.findings : await validateSchema(value, canonical, { expectedHash: schema.sha256 });
      const findings = { valid: result.valid, diagnostics: result.diagnostics };
      entries.set(key, { key, target, descriptor, original, findings, hit: inspected.hit, diagnostic: inspected.hit ? 'cache-hit' : inspected.diagnostic, stored: false });
      return structuredClone(findings);
    },
    async run(invoke) {
      let result;
      const decorate = (value, extra = []) => ({ ...value, provenance: [...value.provenance, ...[...inputs.values(), ...support.values()].map(bytesProof), ...[...entries.values()].flatMap(e => e.original.present ? [e.original.oversized ? e.original.metadata : bytesProof(e.original.snapshot)] : e.readback ? [bytesProof(e.readback)] : [])], diagnostics: [...value.diagnostics, ...extra, ...[...entries.values()].map(e => ({ code: e.diagnostic, key: e.key, scope: 'immutable-schema' }))], data: { ...value.data, cache: { scope: 'immutable-schema', entries: [...entries.values()].map(e => ({ key: e.key, hit: e.hit, stored: e.stored, diagnostic: e.diagnostic })) } } });
      try {
        return await withMutationResult({ group, action, options, adapters, request, protectedPaths: [...protectedPaths], freshCheck: freshInputs, publish: async ({ assertHeld }) => {
          result = await invoke();
          // A denied/failed domain publication cannot be converted into success by cache persistence.
          if (!['success', 'mismatch'].includes(result.outcome)) return decorate(result);
          await assertHeld(); await freshInputs(); await freshRecords();
          for (const e of entries.values()) {
            if (e.hit || e.original.present) continue; // A corrupt/incompatible record is an explicit miss, never overwritten.
            await assertHeld(); await assertWritePath(e.target);
            const record = cacheRecord(e.descriptor, e.findings); const bytes = Buffer.from(canonicalJSON(record) + '\n'); if (bytes.length > RECORD_LIMIT) fail('input-bound', 'Immutable cache record exceeds bound');
            const handle = await fs.open(e.target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
            await assertHeld(); const actual = await readSnapshot(e.target, { maxBytes: RECORD_LIMIT, rejectHardlinks: true });
            if (actual.sha256 !== sha256(bytes) || actual.length !== bytes.length || !inspectCache(JSON.parse(actual.bytes), e.descriptor).hit) fail('recovery-required', 'Cache readback failed'); e.readback = bytesProof(actual); e.stored = true;
          }
          await assertHeld(); const directory = await fs.open(root, constants.O_RDONLY); try { await directory.sync(); } finally { await directory.close(); }
          await assertHeld(); return decorate(result);
        } });
      } catch (e) {
        if (!result) throw e;
        // Preserve actual domain publication facts and primary/secondary diagnostics after cache failure.
        return { ...decorate(result, [{ code: 'cache-publication-failed', message: 'Optional cache failed; existing domain facts retained; no retry or cleanup' }, { code: e instanceof KitError ? e.code : 'execution-failed', message: e instanceof KitError ? e.message : 'Operation failed; raw diagnostics withheld' }, ...cleanupDiagnostics(e)]), outcome: 'denied' };
      }
    }
  };
  return cache;
}

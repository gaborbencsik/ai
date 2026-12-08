import * as fs from 'node:fs/promises';
import path from 'node:path';
import { readJSON, readSnapshot, canonicalJSON, sha256, canonicalPath, assertWritePath, overlaps, fail } from '../../common/core.mjs';
import { cacheRecord, immutableKey, inspectCache, validatorDependencies } from '../../common/validation.mjs';
import { createMutationScope } from './mutation-result.mjs';
import { validateDomainSchema, CATALOG_SCHEMA_HASH } from './documents.mjs';

// Group-owned immutable content cache only. Domain policy/approval/preimages and
// live journal readbacks are always independently and freshly checked.
export async function validateCached(value, schemaPath, expectedHash, { options, adapters, inputHash, protectedPaths = [], mutation = createMutationScope() }) {
  const schema = await readSnapshot(schemaPath, { maxBytes: options['max-input-bytes'] });
  if (schema.sha256 !== expectedHash) fail('schema-identity', 'Schema fingerprint changed');
  const { validatorVersion } = validatorDependencies();
  const profile = expectedHash === CATALOG_SCHEMA_HASH ? 'pinned-catalog-strictTypes-false' : 'strict';
  const descriptor = { version: '1.0.0', inputHashes: [inputHash], schemaHashes: [expectedHash], validator: { identity: 'installed-Ajv2020+ajv-formats', version: validatorVersion }, configuration: { version: '1.0.0', value: { profile, unicodeRegExp: false, allErrors: true } } };
  if (!options['cache-root']) return validateDomainSchema(value, schemaPath, expectedHash);
  if (options['allow-write'] !== true || !options.approval) fail('mutation-denied', 'Cache opt-in requires explicit write flag and approval');
  adapters.require('authorization');
  const root = await canonicalPath(options['cache-root']);
  for (const p of [...protectedPaths, schema.path]) { const protectedPath = await canonicalPath(p); if (overlaps(root, protectedPath) || overlaps(protectedPath, root)) fail('unsafe-path', 'Cache root overlaps a protected input'); }
  const target = await assertWritePath(path.join(root, `${immutableKey(descriptor)}.json`));
  let old = null; let cacheDiagnostic = 'cache-miss-absent';
  try { await fs.lstat(target); old = await readJSON(target, { maxBytes: options['max-input-bytes'], rejectHardlinks: true }); }
  catch (e) {
    // readJSON checks regular-file/alias safety before enforcing its byte bound.
    // Oversized regular records are retained corruption misses, not failed source
    // validation. Unsafe paths, symlinks, hardlinks and other read failures deny.
    if (!['ENOENT', 'invalid-json', 'input-bound'].includes(e.code)) throw e;
    if (e.code === 'invalid-json') cacheDiagnostic = 'cache-miss-invalid-record';
    if (e.code === 'input-bound') cacheDiagnostic = 'cache-miss-input-bound';
  }
  if (old) {
    const inspected = inspectCache(old.value, descriptor);
    if (inspected.hit) return { ...inspected.findings, schemaSha256: expectedHash, cache: { hit: true, key: immutableKey(descriptor) } };
    cacheDiagnostic = inspected.diagnostic;
  }
  const validation = await validateDomainSchema(value, schemaPath, expectedHash);
  // An existing corrupt content-addressed record is an explicit miss, not silently
  // replaced. Approval is still required by the CLI for opt-in cache invocations.
  if (old || cacheDiagnostic !== 'cache-miss-absent') return { ...validation, cache: { hit: false, diagnostic: cacheDiagnostic, persisted: false } };
  const bytes = canonicalJSON(cacheRecord(descriptor, { valid: validation.valid, diagnostics: validation.diagnostics })) + '\n';
  const request = { version: '1.0.0', operationId: immutableKey(descriptor), operation: 'immutable-schema-cache', paths: [target], base: inputHash, inputHashes: [inputHash, expectedHash], purpose: 'cache' };
  const persistence = await mutation.run({ options, request, adapters, protectedPaths: [...protectedPaths, schema.path], freshCheck: async () => { if ((await readSnapshot(schema.path)).sha256 !== expectedHash) fail('mutation-denied', 'Schema changed before cache persistence'); }, publish: async ({ assertHeld }) => {
    await assertHeld(); await assertWritePath(target); const handle = await fs.open(target, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    const dir = await fs.open(root, 'r'); try { await dir.sync(); } finally { await dir.close(); }
    await assertHeld(); const readback = await readSnapshot(target, { rejectHardlinks: true });
    if (readback.sha256 !== sha256(bytes) || readback.length !== Buffer.byteLength(bytes) || readback.mode !== 0o600) fail('recovery-required', 'Cache readback differs');
    await assertHeld();
    return { version: '1.0.0', kind: 'schema-cache-persistence', key: immutableKey(descriptor), path: target, sha256: readback.sha256, length: readback.length, mode: readback.mode, inputHashes: [inputHash], schemaHashes: [expectedHash], validation: { valid: validation.valid, diagnostics: structuredClone(validation.diagnostics) }, readback: { sha256: readback.sha256, length: readback.length, mode: readback.mode }, persisted: true };
  } });
  return { ...validation, cache: { hit: false, diagnostic: cacheDiagnostic, persisted: persistence.persisted } };
}

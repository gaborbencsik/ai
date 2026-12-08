import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readJSON, readSnapshot, sha256, canonicalJSON, fail, exactKeys } from './core.mjs';

export const OPENCLI_SHA256 = '77dd6a1202534f90476aabaeccb9ae39c6085ffeafc43a9c323f0dfd057c2d5f';
export const OPENCLI_REVISION = 'e42891559d59e84b1da8a8901450fa37784597ed';
export const OPENCLI_SCHEMA = fileURLToPath(new URL('../schemas/opencli-0.1.schema.json', import.meta.url));
const packageRequire = createRequire(new URL('../../package.json', import.meta.url));
const dependencyPath = member => fileURLToPath(new URL(`../../node_modules/${member}`, import.meta.url));
export function validatorDependencies() {
  try {
    const declared = packageRequire('./package.json').dependencies;
    // Trusted package code/dependencies are local, never inferred from a consumer
    // repository, NODE_PATH, SpecForge checkout or an ancestor node_modules tree.
    for (const name of ['ajv', 'ajv-formats']) {
      const metadata = packageRequire(dependencyPath(`${name}/package.json`));
      if (metadata.version !== declared[name]) throw Error('Dependency version differs');
      const requireDependency = createRequire(dependencyPath(`${name}/package.json`));
      for (const dependency of Object.keys(metadata.dependencies ?? {})) {
        if (requireDependency.resolve(`${dependency}/package.json`) !== dependencyPath(`${dependency}/package.json`)) throw Error('Dependency escaped local closure');
      }
    }
    const ajvPackagePath = dependencyPath('ajv/package.json');
    const ajvCodePath = dependencyPath('ajv/dist/2020.js');
    const formatsPackagePath = dependencyPath('ajv-formats/package.json');
    const formatsPath = dependencyPath('ajv-formats/dist/index.js');
    const Ajv2020 = packageRequire(ajvCodePath).default;
    const addFormats = packageRequire(formatsPath);
    const validatorVersion = `${packageRequire(ajvPackagePath).version}/${packageRequire(formatsPackagePath).version}`;
    return { Ajv2020, addFormats: addFormats.default ?? addFormats, formatsPath, ajvPackagePath, ajvCodePath, formatsPackagePath, validatorVersion };
  } catch { fail('unavailable-dependency', 'Declared local Ajv dependency closure unavailable; no installation attempted'); }
}
function localRefs(value) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, '$ref') && (typeof value.$ref !== 'string' || !value.$ref.startsWith('#'))) fail('unsupported-schema', 'Only local fragment schema references supported');
  if (Object.hasOwn(value, '$dynamicRef') && !value.$dynamicRef.startsWith('#')) fail('unsupported-schema', 'Only local fragment schema references supported');
  for (const item of Object.values(value)) localRefs(item);
}
export async function validateSchema(value, schemaPath, { expectedHash } = {}) {
  const snapshot = await readJSON(schemaPath);
  if (expectedHash && snapshot.sha256 !== expectedHash) fail('schema-identity', 'Schema hash does not match pinned identity');
  localRefs(snapshot.value);
  const { Ajv2020, addFormats } = validatorDependencies();
  const ajv = new Ajv2020({ allErrors: true, strict: true, unicodeRegExp: false }); addFormats(ajv);
  let validate; try { validate = ajv.compile(snapshot.value); } catch { fail('unsupported-schema', 'Installed validator cannot interpret schema'); }
  const valid = validate(value);
  return { valid, schemaSha256: snapshot.sha256, diagnostics: valid ? [] : validate.errors.map(e => ({ code: 'schema-mismatch', pointer: e.instancePath, keyword: e.keyword, schemaPointer: e.schemaPath })) };
}
export async function validateOpenCLI(value, schemaPath = OPENCLI_SCHEMA) { return validateSchema(value, schemaPath, { expectedHash: OPENCLI_SHA256 }); }
export function immutableKey(descriptor) {
  exactKeys(descriptor, ['version', 'inputHashes', 'schemaHashes', 'validator', 'configuration']);
  if (descriptor.version !== '1.0.0' || !Array.isArray(descriptor.inputHashes) || !descriptor.inputHashes.length || !Array.isArray(descriptor.schemaHashes) || !descriptor.schemaHashes.length || [...descriptor.inputHashes, ...descriptor.schemaHashes].some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))) fail('cache-shape', 'Complete immutable hash inputs required');
  exactKeys(descriptor.validator, ['identity', 'version']); exactKeys(descriptor.configuration, ['version', 'value']);
  for (const text of [descriptor.validator.identity, descriptor.validator.version, descriptor.configuration.version]) if (typeof text !== 'string' || !text) fail('cache-shape', 'Versioned validator and configuration identities required');
  return sha256(canonicalJSON(descriptor));
}
function validateFindings(findings) {
  exactKeys(findings, ['valid', 'diagnostics']);
  if (typeof findings.valid !== 'boolean' || !Array.isArray(findings.diagnostics)) fail('cache-shape', 'Only immutable validation findings are cacheable');
  for (const diagnostic of findings.diagnostics) {
    exactKeys(diagnostic, ['code'], ['pointer', 'keyword', 'schemaPointer']);
    if (Object.values(diagnostic).some(v => typeof v !== 'string')) fail('cache-shape', 'Unsupported immutable diagnostic');
  }
}
export function cacheRecord(descriptor, findings) {
  validateFindings(findings);
  const payload = { version: '1.0.0', key: immutableKey(descriptor), descriptor, findings }; return { ...payload, sha256: sha256(canonicalJSON(payload)) };
}
export function inspectCache(record, descriptor) {
  try {
    exactKeys(record, ['version', 'key', 'descriptor', 'findings', 'sha256']);
    const { sha256: hash, ...payload } = record;
    validateFindings(record.findings);
    if (record.version !== '1.0.0' || hash !== sha256(canonicalJSON(payload)) || record.key !== immutableKey(record.descriptor) || record.key !== immutableKey(descriptor)) return { hit: false, diagnostic: 'cache-miss-integrity-or-key' };
    return { hit: true, findings: record.findings };
  } catch { return { hit: false, diagnostic: 'cache-miss-invalid-record' }; }
}
// Pure cache APIs never publish records. A group must use an approved isolated root and withMutation.
export async function verifySchemaCopy(sourcePath) {
  const source = await readSnapshot(sourcePath); const copy = await readSnapshot(OPENCLI_SCHEMA);
  return source.sha256 === OPENCLI_SHA256 && source.bytes.equals(copy.bytes);
}

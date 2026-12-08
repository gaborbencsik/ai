import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readJSON, canonicalPath, canonicalJSON, sha256, memberPath, fail, exactKeys, LIMITS } from '../../common/core.mjs';
import { validatorDependencies } from '../../common/validation.mjs';

export const CATALOG_SCHEMA = fileURLToPath(new URL('../../schemas/widget-step-patterns.schema.json', import.meta.url));
export const CATALOG_SCHEMA_HASH = '1fc9afdd96431417ae80a9449274865298e6d70501684c568eb31111f9c5f525';
export const EXTRACTION_CONTRACT = 'extract.py:sha256:6dfa366d2ed557260a61f2a84ea6dd9e6bb9709f84790d4ab0be0fe86f18585c';
const child = promisify(execFile);
export const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const commitId = v => typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
export function text(v) { if (typeof v !== 'string' || !v) fail('input-shape', 'Required nonempty literal missing'); return v; }
export function list(v) { if (!Array.isArray(v) || v.length > LIMITS.files) fail('input-shape', 'Bounded array required'); return v; }
export function occurrenceId(o) {
  exactKeys(o, ['scenarioId', 'stepIndex']); text(o.scenarioId);
  if (!Number.isSafeInteger(o.stepIndex) || o.stepIndex < 0) fail('input-shape', 'Invalid zero-based occurrence identity');
  return `${o.scenarioId}/${o.stepIndex}`;
}
function location(l, span = false) {
  if (!l || !commitId(l.commit)) fail('input-shape', 'Pinned source location required'); memberPath(l.path);
  for (const k of span ? ['startLine', 'endLine'] : ['line']) if (!Number.isSafeInteger(l[k]) || l[k] < 1) fail('input-shape', 'Invalid source line');
  if (span && l.endLine < l.startLine) fail('input-shape', 'Invalid source span');
}
function unique(items, key, label) {
  const map = new Map(); for (const item of items) { const id = key(item); if (map.has(id)) fail('ambiguous-identity', `Conflicting ${label} identity: ${id}`); map.set(id, item); } return map;
}
export function adaptExtraction(value) {
  exactKeys(value, ['metadata', 'counts', 'widgetBreakdown', 'sourceFiles', 'unresolvedSourceReferences', 'unresolvedCatalogReferences', 'definitions', 'occurrences', 'catalogStepRecords'], ['supplementalImplementationWork']);
  const meta = value.metadata; if (!meta || !commitId(meta.sourceCommit) || !digest(meta.catalogSha256) || meta.catalogSha256AfterExtraction !== meta.catalogSha256) fail('input-shape', 'Unsupported extraction source contract');
  memberPath(meta.catalogPath);
  if (meta.filter !== 'scenarioSpecification[occurrence.scenarioId] == specified AND occurrence implementation.status == in_progress' || meta.sourceMethod !== 'git show <pinned commit>:<path> only; no shared adapter worktree or index content used.') fail('unsupported-contract', 'Unknown extraction generator contract');
  const snapshots = [{ file: meta.catalogPath, sha256: meta.catalogSha256, role: 'original_extraction' }, ...list(meta.catalogSnapshots ?? [])];
  for (const s of snapshots) { memberPath(s.file); if (!digest(s.sha256) || !['original_extraction', 'implementation_bookkeeping'].includes(s.role)) fail('input-shape', 'Invalid explicit catalog snapshot identity'); }
  const sourceFiles = unique(list(value.sourceFiles), f => {
    memberPath(f.path); if (f.commit !== meta.sourceCommit || !digest(f.sha256) || !Number.isSafeInteger(f.bytes) || f.bytes < 0) fail('input-shape', 'Invalid committed source identity'); return f.path;
  }, 'source file');
  const records = unique(list(value.occurrences), r => {
    if (r.occurrenceId !== occurrenceId(r.occurrence)) fail('input-shape', 'Occurrence literal differs from exact identity');
    for (const k of ['sourceStepId', 'sourceText', 'definitionId', 'bindingId', 'catalogStepPointer', 'mappingPointer', 'widget']) text(r[k]);
    if (!['specified', 'partial', 'unresolved'].includes(r.scenarioSpecification) || !['in_progress', 'implemented', 'blocked', 'unimplemented'].includes(r.implementationStatus)) fail('input-shape', 'Unknown recorded source classification');
    if (!r.mapping || typeof r.mapping !== 'object' || !['in_progress', 'implemented', 'blocked', 'unimplemented'].includes(r.mapping.status) || !list(r.mapping.occurrences).some(o => occurrenceId(o) === r.occurrenceId)) fail('input-shape', 'Required recorded mapping identity missing');
    location(r.featureLocation); location(r.bindingSourceLocation, true); location(r.registrationSourceLocation, true); memberPath(r.adapterFile);
    if ([r.featureLocation, r.bindingSourceLocation, r.registrationSourceLocation].some(l => l.commit !== meta.sourceCommit)) fail('input-shape', 'Mixed pinned commits');
    return r.occurrenceId;
  }, 'occurrence');
  const usages = new Map(); const definitions = unique(list(value.definitions), d => {
    text(d.definitionId); location(d.sourceLocation, true); text(d.exactRegistrationSource);
    if (d.sourceLocation.commit !== meta.sourceCommit || d.selectedUsageCount !== list(d.selectedUsages).length) fail('input-shape', 'Definition usage count or source mismatch');
    for (const u of d.selectedUsages) {
      const r = records.get(u.occurrenceId); if (!r || r.definitionId !== d.definitionId || usages.has(u.occurrenceId)) fail('ambiguous-identity', 'Conflicting selected usage pointers');
      for (const k of ['sourceStepId', 'sourceText', 'bindingId', 'adapterFile', 'mappingPointer', 'widget']) if (u[k] !== r[k]) fail('input-shape', 'Selected usage differs from source occurrence');
      for (const k of ['featureLocation', 'bindingSourceLocation']) if (canonicalJSON(u[k]) !== canonicalJSON(r[k])) fail('input-shape', 'Selected usage source location differs');
      if (!['in_progress', 'implemented', 'blocked', 'unimplemented'].includes(u.implementationStatus)) fail('input-shape', 'Unknown selected mapping status');
      for (const ref of list(u.catalogReferences ?? [])) {
        memberPath(ref.file); if (!digest(ref.sha256) || !snapshots.some(s => s.file === ref.file && s.sha256 === ref.sha256)) fail('input-shape', 'Undeclared catalog reference identity');
        for (const k of ['stepPointer', 'occurrencePointer', 'implementationPointer']) text(ref[k]);
      }
      usages.set(u.occurrenceId, { usage: u, definition: d });
    }
    return d.definitionId;
  }, 'definition');
  if (usages.size !== records.size) fail('input-shape', 'Selected usage inventory differs from extraction occurrences');
  list(value.catalogStepRecords); list(value.unresolvedCatalogReferences); list(value.unresolvedSourceReferences); list(value.widgetBreakdown);
  return { value, records, usages, definitions, sourceFiles, snapshots, contractIdentity: EXTRACTION_CONTRACT };
}
export async function readExtraction(file, maxBytes) {
  const snapshot = await readJSON(file, { maxBytes }); return { snapshot, ...adaptExtraction(snapshot.value) };
}
// Private, non-JSON details for complete independent schema-error identity.
// Cache/external finding DTOs remain bounded and do not expose Ajv constraints.
export const SCHEMA_ERRORS = Symbol('independent-schema-errors');
function localSchemaRefs(value) {
  if (!value || typeof value !== 'object') return;
  for (const key of ['$ref', '$dynamicRef']) if (Object.hasOwn(value, key) && (typeof value[key] !== 'string' || !value[key].startsWith('#'))) fail('unsupported-schema', 'Only local fragment schema references supported');
  for (const item of Object.values(value)) localSchemaRefs(item);
}
export async function validateDomainSchema(value, schemaPath, expectedHash) {
  const schema = await readJSON(schemaPath);
  if (schema.sha256 !== expectedHash) fail('schema-identity', 'Domain schema differs from approved fingerprint');
  localSchemaRefs(schema.value);
  const { Ajv2020, addFormats } = validatorDependencies();
  // Only the pinned catalog's type alternatives in oneOf need this authoring-lint
  // exception. All other schema fingerprints retain shared strict settings.
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: expectedHash === CATALOG_SCHEMA_HASH ? false : true, unicodeRegExp: false }); addFormats(ajv);
  let validate; try { validate = ajv.compile(schema.value); } catch { fail('unsupported-schema', 'Approved domain schema cannot be interpreted'); }
  const valid = validate(value);
  const errors = valid ? [] : structuredClone(validate.errors);
  return { valid, schemaSha256: schema.sha256, diagnostics: errors.map(e => ({ code: 'schema-mismatch', pointer: e.instancePath, keyword: e.keyword, schemaPointer: e.schemaPath })), [SCHEMA_ERRORS]: errors };
}
export async function readCatalog(file, maxBytes, validateContent = validateDomainSchema) {
  const snapshot = await readJSON(file, { maxBytes });
  if (snapshot.value.$schema !== './schema/widget-step-patterns.schema.json') fail('unsupported-contract', 'Unsupported catalog schema locator');
  const validation = await validateContent(snapshot.value, CATALOG_SCHEMA, CATALOG_SCHEMA_HASH, snapshot.sha256);
  if (!validation.valid) fail('input-shape', 'Catalog schema cannot be interpreted as supported structure');
  const records = new Map(); const findings = []; const ids = new Set();
  for (const [pi, pattern] of snapshot.value.patterns.entries()) for (const [si, step] of pattern.steps.entries()) {
    const pointer = `/patterns/${pi}/steps/${si}`; const scope = new Set(step.occurrences.map(occurrenceId));
    if (scope.size !== step.occurrences.length) fail('ambiguous-identity', 'Duplicate occurrence in catalog step');
    const checkScope = (items, key) => { for (const [i, item] of (items ?? []).entries()) if (item.occurrences.some(o => !scope.has(occurrenceId(o)))) findings.push({ code: 'scope-mismatch', pointer: `${pointer}/${key}/${i}` }); };
    for (const key of ['implementations', 'acceptanceCriteria', 'test-cases', 'sources', 'openQuestions', 'occurrenceAnnotations']) checkScope(step[key], key);
    checkScope(step.verification.executions, 'verification/executions');
    const criteria = new Map(step.acceptanceCriteria.map(c => [c.id, c])); const cases = new Map(step['test-cases'].map(c => [c.id, c]));
    for (const c of [...step.acceptanceCriteria, ...step['test-cases'], ...(step.openQuestions ?? [])]) { if (ids.has(c.id)) findings.push({ code: 'duplicate-tracking-id', pointer }); ids.add(c.id); }
    for (const [i, c] of step['test-cases'].entries()) for (const id of c.criterionIDs) {
      const criterion = criteria.get(id);
      if (!criterion || c.occurrences.some(o => !criterion.occurrences.some(v => occurrenceId(v) === occurrenceId(o)))) findings.push({ code: 'criterion-reference-mismatch', pointer: `${pointer}/test-cases/${i}/criterionIDs` });
    }
    for (const v of [step.verification, ...(step.verification.executions ?? [])]) for (const id of v.testCases) {
      const c = cases.get(id); if (!c || v.occurrences?.some(o => !c.occurrences.some(a => occurrenceId(a) === occurrenceId(o)))) findings.push({ code: 'case-reference-mismatch', pointer: `${pointer}/verification` });
    }
    for (const [oi, o] of step.occurrences.entries()) {
      const id = occurrenceId(o); if (records.has(id)) fail('ambiguous-identity', `Conflicting catalog occurrence: ${id}`);
      const mappings = step.implementations.map((m, mi) => ({ mapping: m, mappingPointer: `${pointer}/implementations/${mi}` })).filter(m => m.mapping.occurrences.some(v => occurrenceId(v) === id));
      if (mappings.length > 1) fail('ambiguous-identity', `Conflicting catalog mappings: ${id}`);
      const classification = snapshot.value.scenarioSpecification[o.scenarioId]; if (!classification) fail('input-shape', 'Missing scenario specification');
      const latestRecordedResultByCase = {};
      for (const v of step.verification.executions ?? []) if (v.occurrences.some(a => occurrenceId(a) === id)) for (const cid of v.testCases) latestRecordedResultByCase[cid] = v.result;
      records.set(id, { occurrence: o, occurrenceId: id, patternId: pattern.id, step, stepPointer: pointer, occurrencePointer: `${pointer}/occurrences/${oi}`, ...mappings[0], classification, latestRecordedResultByCase });
    }
  }
  const scenarios = new Set([...records.values()].map(r => r.occurrence.scenarioId));
  if (Object.keys(snapshot.value.scenarioSpecification).some(id => !scenarios.has(id))) findings.push({ code: 'scenario-inventory-mismatch', pointer: '/scenarioSpecification' });
  if (validation.cache?.diagnostic) findings.push({ code: validation.cache.diagnostic, pointer: '' });
  return { snapshot, records, findings, cache: validation.cache ?? null, contractIdentity: `catalog-schema:sha256:${CATALOG_SCHEMA_HASH}` };
}
async function gitBytes(root, args, maxBytes) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(environment, { GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' });
  try { const r = await child('git', ['--no-pager', '--literal-pathspecs', '-C', root, ...args], { encoding: 'buffer', maxBuffer: maxBytes + 1, env: environment }); if (r.stdout.length > maxBytes) fail('input-bound', 'Committed source exceeds bound'); return r.stdout; }
  catch { fail('unavailable-source', 'Required pinned Git object is unavailable or exceeds bound'); }
}
export async function proveSources(extraction, record, definition, options) {
  const root = await canonicalPath(options['source-root'] ?? process.cwd()); const commit = extraction.value.metadata.sourceCommit;
  if (options.base && options.base !== commit) fail('source-identity-mismatch', 'Explicit base differs from pinned source commit');
  const maxBytes = options['max-input-bytes'] ?? LIMITS.inputBytes; const proofs = []; const memo = new Map();
  const blob = async p => {
    if (memo.has(p)) return memo.get(p); memberPath(p);
    const source = extraction.sourceFiles.get(p); if (!source) fail('input-shape', 'Source location absent from extraction source inventory');
    const bytes = await gitBytes(root, ['show', `${commit}:${p}`], maxBytes);
    if (sha256(bytes) !== source.sha256 || bytes.length !== source.bytes) fail('source-hash-mismatch', 'Pinned blob differs from recorded source identity', 1);
    const tree = (await gitBytes(root, ['ls-tree', commit, '--', p], 1024)).toString('utf8'); const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t/.exec(tree);
    if (!match) fail('unsafe-input', 'Pinned source is not a regular Git blob');
    let value; try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('input-shape', 'Pinned source is not UTF-8'); }
    proofs.push({ path: p, commit, blob: match[2], mode: match[1], sha256: source.sha256, length: source.bytes }); memo.set(p, value); return value;
  };
  const feature = await blob(record.featureLocation.path);
  if (feature.split(/\r?\n/)[record.featureLocation.line - 1]?.trim() !== record.sourceText) fail('source-join-mismatch', 'Pinned feature text differs from source occurrence', 1);
  const registration = await blob(definition.sourceLocation.path);
  if (registration.split('\n').slice(definition.sourceLocation.startLine - 1, definition.sourceLocation.endLine).join('\n') !== definition.exactRegistrationSource) fail('source-join-mismatch', 'Pinned registration span differs', 1);
  const bindingText = await blob(record.bindingSourceLocation.path); let bindings;
  try { bindings = JSON.parse(bindingText); } catch { fail('input-shape', 'Pinned binding source is not JSON'); }
  const matches = []; for (const s of list(bindings.scenarios)) for (const b of list(s.bindings)) if (b.id === record.bindingId) matches.push({ s, b });
  if (matches.length !== 1) fail('ambiguous-identity', 'Pinned binding identity is ambiguous or absent');
  const { s, b } = matches[0];
  if (s.sourceId !== record.occurrence.scenarioId || b.stepIndex !== record.occurrence.stepIndex || b.sourceText !== record.sourceText || b.definitionId !== definition.definitionId || s.featurePath !== record.featureLocation.path || b.sourceLine !== record.featureLocation.line || s.featureHash !== sha256(feature)) fail('source-join-mismatch', 'Pinned binding/source join differs', 1);
  const manifestPaths = [...extraction.sourceFiles.keys()].filter(p => p.endsWith('/binding-manifest.json'));
  if (manifestPaths.length !== 1) fail('input-shape', 'Exact binding manifest source required');
  let manifest; try { manifest = JSON.parse(await blob(manifestPaths[0])); } catch { fail('input-shape', 'Pinned binding manifest is not JSON'); }
  const sources = list(manifest.sourceSteps).filter(v => list(v.occurrences).some(o => o.scenarioId === record.occurrence.scenarioId && o.stepIndex === record.occurrence.stepIndex));
  const match = list(manifest.matchMatrix).filter(v => v.sourceStepId === record.sourceStepId);
  const defs = list(manifest.definitions).filter(v => v.id === definition.definitionId);
  if (sources.length !== 1 || sources[0].id !== record.sourceStepId || sources[0].fullText !== record.sourceText || match.length !== 1 || match[0].definitionId !== definition.definitionId || defs.length !== 1 || defs[0].regex !== b.regex) fail('source-join-mismatch', 'Pinned manifest source/definition identity differs', 1);
  await blob(record.adapterFile);
  return proofs;
}
export function joinOccurrence(extraction, catalog, id) {
  const record = extraction.records.get(id); const selected = extraction.usages.get(id); const current = catalog.records.get(id);
  if (!record || !selected || !current) fail('missing-occurrence', 'Exact occurrence join unavailable');
  const known = extraction.snapshots.filter(s => s.file === extraction.value.metadata.catalogPath && s.sha256 === catalog.snapshot.sha256);
  if (!known.length) fail('catalog-snapshot-mismatch', 'Current catalog hash is not an explicit extraction snapshot', 1);
  if (current.step.step !== record.sourceText || (current.mapping && (current.mapping.bindingId !== record.bindingId || current.mapping.definitionFile !== selected.definition.sourceLocation.path || current.mapping.adapterFile !== record.adapterFile))) fail('source-join-mismatch', 'Current catalog mapping differs from pinned source identity', 1);
  for (const ref of selected.usage.catalogReferences ?? []) if (ref.sha256 === catalog.snapshot.sha256 && (ref.stepPointer !== current.stepPointer || ref.occurrencePointer !== current.occurrencePointer || ref.implementationPointer !== current.mappingPointer)) fail('catalog-pointer-mismatch', 'Current recorded catalog pointers differ', 1);
  return { record, ...selected, current, snapshotRoles: known.map(s => s.role) };
}
export const snapshotProof = s => ({ path: s.path, sha256: s.sha256, length: s.length });

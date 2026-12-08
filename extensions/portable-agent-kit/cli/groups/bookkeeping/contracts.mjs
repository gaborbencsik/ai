import path from 'node:path';
import { readJSON, readSnapshot, canonicalPath, canonicalJSON, sha256, exactKeys, fail, LIMITS, memberPath, redact } from '../../common/core.mjs';
import { adaptExtraction, occurrenceId, digest, commitId, text, list, snapshotProof, validateDomainSchema, SCHEMA_ERRORS } from '../occurrence/documents.mjs';
import { validateCached } from '../occurrence/cache.mjs';
import { applyDeltas, at, pointerParts, preservedNulls } from './delta.mjs';

function rejectRecognizedSecrets(value) {
  if (canonicalJSON(redact(value)) !== canonicalJSON(value)) fail('sensitive-input', 'Recognized sensitive content cannot be emitted as exact bookkeeping images; no sensitive publication authority is supplied');
}
export function validateIntent(value) {
  exactKeys(value, ['version', 'kind', 'operationId', 'source', 'publication', 'deltas']);
  if (value.version !== '1.0.0' || value.kind !== 'bookkeeping-intent') fail('input-shape', 'Unsupported intent wrapper version');
  text(value.operationId); if (value.operationId.length > 256) fail('input-bound', 'Operation identity exceeds bound');
  exactKeys(value.source, ['commit', 'occurrenceId', 'scenarioId', 'stepIndex', 'sourceStepId', 'definitionId', 'bindingId', 'catalogPointer', 'selection']);
  const s = value.source; if (!commitId(s.commit) || s.occurrenceId !== occurrenceId({ scenarioId: s.scenarioId, stepIndex: s.stepIndex }) || !['selected', 'supplemental'].includes(s.selection)) fail('input-shape', 'Exact source and explicit selection identity required');
  for (const k of ['sourceStepId', 'definitionId', 'bindingId']) text(s[k]); pointerParts(s.catalogPointer);
  exactKeys(value.publication, ['root', 'journal']); text(value.publication.root); memberPath(value.publication.journal);
  if (!list(value.deltas).length) fail('input-shape', 'Explicit delta required');
  for (const d of value.deltas) { exactKeys(d, ['document', 'pointer', 'operation', 'before', 'value']); pointerParts(d.pointer); if (!['input', 'catalog'].includes(d.document) || !['append', 'replace'].includes(d.operation)) fail('input-shape', 'Unsupported delta operation'); }
  return value;
}
export async function createProposal(intent, snapshots) {
  validateIntent(intent);
  const root = await canonicalPath(intent.publication.root); const journalPath = path.join(root, intent.publication.journal);
  const extraction = adaptExtraction(snapshots[0].value);
  if (extraction.value.metadata.sourceCommit !== intent.source.commit) fail('source-identity-mismatch', 'Intent commit differs from extraction source');
  if (intent.source.selection === 'selected') {
    const record = extraction.records.get(intent.source.occurrenceId);
    if (!record || ['sourceStepId', 'definitionId', 'bindingId'].some(k => record[k] !== intent.source[k])) fail('source-identity-mismatch', 'Intent selected source differs or is absent');
  } else if (extraction.records.has(intent.source.occurrenceId)) fail('selection-mismatch', 'Original selected occurrence cannot be relabelled supplemental');
  const target = at(snapshots[1].value, intent.source.catalogPointer);
  const scope = target.occurrences;
  if (!Array.isArray(scope) || !scope.some(o => occurrenceId(o) === intent.source.occurrenceId)) fail('source-identity-mismatch', 'Catalog pointer does not contain the exact intent occurrence');
  const files = snapshots.map((s, i) => {
    const document = i === 0 ? 'input' : 'catalog';
    memberPath(path.relative(root, s.path).split(path.sep).join('/'));
    const originalText = new TextDecoder('utf-8', { fatal: true }).decode(s.bytes);
    rejectRecognizedSecrets(s.value);
    const candidateText = applyDeltas(originalText, intent.deltas.filter(d => d.document === document));
    rejectRecognizedSecrets(JSON.parse(candidateText));
    return { document, path: s.path, mode: s.mode, preimage: { text: originalText, sha256: s.sha256, length: s.length }, candidate: { text: candidateText, sha256: sha256(candidateText), length: Buffer.byteLength(candidateText) } };
  });
  if (files.some(f => f.path === journalPath) || files[0].path === files[1].path) fail('unsafe-path', 'Document and journal identities must be distinct');
  const preservationHash = sha256(canonicalJSON(files.map(f => ({ document: f.document, preimageHash: f.preimage.sha256, deltas: intent.deltas.filter(d => d.document === f.document) }))));
  return { version: '1.0.0', kind: 'bookkeeping-proposal', operationId: intent.operationId, intent, root, journalPath, files, preservationHash };
}
export function validateProposalShape(p) {
  exactKeys(p, ['version', 'kind', 'operationId', 'intent', 'root', 'journalPath', 'files', 'preservationHash']); validateIntent(p.intent);
  if (p.version !== '1.0.0' || p.kind !== 'bookkeeping-proposal' || p.operationId !== p.intent.operationId || !digest(p.preservationHash) || !Array.isArray(p.files) || p.files.length !== 2) fail('input-shape', 'Unsupported exact pair proposal wrapper');
  text(p.root); text(p.journalPath);
  for (const [i, f] of p.files.entries()) {
    exactKeys(f, ['document', 'path', 'mode', 'preimage', 'candidate']);
    if (f.document !== (i === 0 ? 'input' : 'catalog') || !Number.isInteger(f.mode) || f.mode < 0 || f.mode > 0o777) fail('input-shape', 'Invalid document role or mode'); text(f.path);
    for (const image of [f.preimage, f.candidate]) {
      exactKeys(image, ['text', 'sha256', 'length']);
      if (typeof image.text !== 'string' || !digest(image.sha256) || sha256(image.text) !== image.sha256 || Buffer.byteLength(image.text) !== image.length) fail('input-shape', 'Exact JSON image hash or length differs');
      let value; try { value = JSON.parse(image.text); } catch { fail('input-shape', 'Full JSON image is invalid'); }
      rejectRecognizedSecrets(value);
    }
  }
  return p;
}
function findings(value) {
  for (const f of list(value)) { exactKeys(f, ['code', 'pointer', 'document']); text(f.code); if (typeof f.pointer !== 'string' || !['input', 'catalog'].includes(f.document)) fail('adapter-contract', 'Invalid bounded domain finding'); }
  return value;
}
export function validateDocumentContract(c) {
  exactKeys(c, ['contractIdentity', 'schemaArtifacts', 'allowedDeltas', 'historyPolicy', 'selectionPolicy', 'operationRecordPolicy']); text(c.contractIdentity);
  if (!Array.isArray(c.schemaArtifacts) || c.schemaArtifacts.length !== 2) fail('adapter-contract', 'Both authoritative schema artifacts required');
  for (const [i, s] of c.schemaArtifacts.entries()) { exactKeys(s, ['role', 'path', 'sha256']); if (s.role !== (i === 0 ? 'input' : 'catalog') || !digest(s.sha256)) fail('adapter-contract', 'Invalid authoritative schema identity'); text(s.path); }
  for (const d of list(c.allowedDeltas)) { exactKeys(d, ['document', 'pointer', 'operation']); pointerParts(d.pointer); if (!['input', 'catalog'].includes(d.document) || !['append', 'replace'].includes(d.operation)) fail('adapter-contract', 'Invalid allowed delta'); }
  exactKeys(c.historyPolicy, ['appendOnly', 'immutable', 'preserveNulls']);
  if (c.historyPolicy.preserveNulls !== true) fail('adapter-contract', 'Null outcomes must be preserved');
  for (const item of [...list(c.historyPolicy.appendOnly), ...list(c.historyPolicy.immutable)]) { exactKeys(item, ['document', 'pointer']); pointerParts(item.pointer); if (!['input', 'catalog'].includes(item.document)) fail('adapter-contract', 'Invalid history document'); }
  exactKeys(c.selectionPolicy, ['selectedInventory', 'supplemental']);
  if (c.selectionPolicy.selectedInventory !== 'preserve' || c.selectionPolicy.supplemental !== 'separate') fail('adapter-contract', 'Selection must remain explicit and preserved');
  exactKeys(c.operationRecordPolicy, ['storage']);
  if (c.operationRecordPolicy.storage !== 'external-proposal-journal') fail('adapter-contract', 'Only external operation records are supported; no inferred domain field');
  return c;
}
export async function validateProposal(p, adapters, maxBytes = LIMITS.inputBytes, options = {}, mutation) {
  validateProposalShape(p);
  const preimages = p.files.map(f => ({ document: f.document, path: f.path, sha256: f.preimage.sha256, length: f.preimage.length, mode: f.mode, bytes: Buffer.from(f.preimage.text), value: JSON.parse(f.preimage.text) }));
  const candidates = p.files.map(f => ({ document: f.document, path: f.path, sha256: f.candidate.sha256, length: f.candidate.length, mode: f.mode, bytes: Buffer.from(f.candidate.text), value: JSON.parse(f.candidate.text) }));
  const recomputed = await createProposal(p.intent, preimages);
  const localFindings = [];
  for (const pointer of ['/metadata', '/counts', '/sourceFiles']) if (canonicalJSON(at(preimages[0].value, pointer)) !== canonicalJSON(at(candidates[0].value, pointer))) localFindings.push({ code: 'original-extraction-provenance-rewrite', document: 'input', pointer });
  const selectedIdentity = v => v.definitions.map(d => ({ definitionId: d.definitionId, selectedUsages: d.selectedUsages.map(u => ({ occurrenceId: u.occurrenceId, sourceStepId: u.sourceStepId, sourceText: u.sourceText, bindingId: u.bindingId, featureLocation: u.featureLocation })) }));
  if (canonicalJSON(selectedIdentity(preimages[0].value)) !== canonicalJSON(selectedIdentity(candidates[0].value))) localFindings.push({ code: 'original-selected-inventory-rewrite', document: 'input', pointer: '/definitions' });
  if (p.intent.source.selection === 'supplemental' && p.intent.deltas.some(d => d.document === 'input' && !d.pointer.startsWith('/supplementalImplementationWork'))) localFindings.push({ code: 'supplemental-selection-promotion', document: 'input', pointer: '/definitions' });
  if (canonicalJSON(recomputed) !== canonicalJSON(p)) localFindings.push({ code: 'proposal-reconstruction-mismatch', document: 'input', pointer: '' });
  const provider = adapters.require('documents');
  const contract = validateDocumentContract(structuredClone(await provider.readSchemas({ input: p.files[0].path, catalog: p.files[1].path, snapshots: preimages.map(snapshotProof) })));
  for (const d of p.intent.deltas) if (!contract.allowedDeltas.some(a => a.document === d.document && a.pointer === d.pointer && a.operation === d.operation)) localFindings.push({ code: 'delta-not-allowed', document: d.document, pointer: d.pointer });
  for (let i = 0; i < 2; i++) {
    const doc = p.files[i].document; localFindings.push(...preservedNulls(preimages[i].value, candidates[i].value).map(f => ({ ...f, document: doc })));
    for (const h of contract.historyPolicy.immutable.filter(h => h.document === doc)) if (canonicalJSON(at(preimages[i].value, h.pointer)) !== canonicalJSON(at(candidates[i].value, h.pointer))) localFindings.push({ code: 'immutable-history-rewrite', document: doc, pointer: h.pointer });
    for (const h of contract.historyPolicy.appendOnly.filter(h => h.document === doc)) {
      const before = at(preimages[i].value, h.pointer); const after = at(candidates[i].value, h.pointer);
      if (!Array.isArray(before) || !Array.isArray(after) || after.length < before.length || canonicalJSON(after.slice(0, before.length)) !== canonicalJSON(before)) localFindings.push({ code: 'append-only-history-rewrite', document: doc, pointer: h.pointer });
    }
  }
  // Complete schema validation is independently performed here and by the trusted
  // domain provider, whose interpretation also checks reference/selection policy.
  const baselineFindings = []; const schemaFindings = []; const cacheResults = [];
  const independentBaseline = new Set();
  const identity = (error, role, schemaHash) => canonicalJSON({ document: role, schemaHash, pointer: error.instancePath, keyword: error.keyword, schemaPointer: error.schemaPath, constraint: error.params });
  for (let i = 0; i < 2; i++) {
    const schema = contract.schemaArtifacts[i]; await readSnapshot(schema.path, { maxBytes });
    const cacheOptions = { ...options, 'max-input-bytes': maxBytes };
    const cachedBefore = await validateCached(preimages[i].value, schema.path, schema.sha256, { options: cacheOptions, adapters, inputHash: preimages[i].sha256, protectedPaths: p.files.map(f => f.path), mutation });
    const cachedAfter = await validateCached(candidates[i].value, schema.path, schema.sha256, { options: cacheOptions, adapters, inputHash: candidates[i].sha256, protectedPaths: p.files.map(f => f.path), mutation });
    for (const [image, result] of [['preimage', cachedBefore], ['candidate', cachedAfter]]) if (result.cache) cacheResults.push({ document: schema.role, image, ...result.cache });
    // Shared cache DTOs deliberately omit private Ajv params. A cache hit cannot
    // substitute complete independent baseline identity; recompute those errors.
    const a = cachedBefore[SCHEMA_ERRORS] ? cachedBefore : await validateDomainSchema(preimages[i].value, schema.path, schema.sha256);
    const b = cachedAfter[SCHEMA_ERRORS] ? cachedAfter : await validateDomainSchema(candidates[i].value, schema.path, schema.sha256);
    baselineFindings.push(...a.diagnostics.map(f => ({ code: f.code, pointer: f.pointer, document: schema.role })));
    for (const error of a[SCHEMA_ERRORS]) independentBaseline.add(identity(error, schema.role, schema.sha256));
    schemaFindings.push(...b[SCHEMA_ERRORS].map(error => ({ identity: identity(error, schema.role, schema.sha256), finding: { code: 'schema-mismatch', pointer: error.instancePath, document: schema.role } })));
  }
  // Retain independent facts before crossing the trusted-code boundary. Even a
  // buggy provider must not mutate the independent baseline or publication DTO.
  const detach = images => images.map(f => ({ ...f, bytes: Buffer.from(f.bytes), value: structuredClone(f.value) }));
  const report = await provider.validateDelta({ preimages: detach(preimages), candidates: detach(candidates), intent: structuredClone(p.intent), baselineFindings: structuredClone(baselineFindings) });
  exactKeys(report, ['valid', 'findings', 'baselineFindings', 'inputHashes', 'candidateHashes', 'contractIdentity']);
  if (typeof report.valid !== 'boolean' || report.contractIdentity !== contract.contractIdentity || canonicalJSON(report.inputHashes) !== canonicalJSON(preimages.map(f => f.sha256)) || canonicalJSON(report.candidateHashes) !== canonicalJSON(candidates.map(f => f.sha256))) fail('adapter-contract', 'Domain validation is not bound to exact inputs/candidates/contract');
  findings(report.findings); findings(report.baselineFindings);
  if (baselineFindings.some(f => !report.baselineFindings.some(r => canonicalJSON(r) === canonicalJSON(f)))) fail('adapter-contract', 'Provider omitted baseline schema findings');
  // Provider semantic additions remain visible, but cannot reclassify a newly
  // observed independent schema failure as an existing one.
  const all = [...localFindings, ...schemaFindings.filter(f => !independentBaseline.has(f.identity)).map(f => f.finding), ...report.findings];
  return { valid: report.valid && all.length === 0, findings: all, baselineFindings: report.baselineFindings, contractIdentity: contract.contractIdentity, schemaArtifacts: contract.schemaArtifacts, cache: cacheResults };
}
export async function readPair(options) {
  return Promise.all(['input', 'catalog'].map(k => readJSON(options[k], { maxBytes: options['max-input-bytes'] ?? LIMITS.inputBytes, rejectHardlinks: true })));
}

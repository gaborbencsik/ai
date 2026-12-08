import { envelope, KitError, canonicalJSON, LIMITS, fail } from '../../common/core.mjs';
import { readExtraction, readCatalog, joinOccurrence, proveSources, snapshotProof } from './documents.mjs';
import { validateCached } from './cache.mjs';
import { mutationCleanupDiagnostic } from '../../common/adapters.mjs';
import { createMutationScope, completedMutationData } from './mutation-result.mjs';
export const apiVersion = '1.0.0';
const sort = (a, b) => a.occurrence.scenarioId < b.occurrence.scenarioId ? -1 : a.occurrence.scenarioId > b.occurrence.scenarioId ? 1 : a.occurrence.stepIndex - b.occurrence.stepIndex;
function changes(left, right, pointer = '') {
  if (canonicalJSON(left) === canonicalJSON(right)) return [];
  if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].sort().flatMap(k => {
      const p = `${pointer}/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      if (!Object.hasOwn(left, k) || !Object.hasOwn(right, k)) return [{ pointer: p, kind: Object.hasOwn(left, k) ? 'removed' : 'added' }];
      return changes(left[k], right[k], p);
    });
  }
  return [{ pointer, kind: 'changed' }];
}
function snapshotStatus(extraction, record) {
  const refs = extraction.usages.get(record.occurrenceId).usage.catalogReferences ?? [];
  return refs.at(-1)?.sha256 ?? extraction.value.metadata.catalogSha256;
}
export async function execute({ action, options, context }) {
  const provenance = []; const mutation = createMutationScope();
  try {
    if (context?.apiVersion !== apiVersion) fail('group-contract', 'Unsupported host API');
    const max = options['max-input-bytes'] ?? LIMITS.inputBytes;
    if (action === 'compare') {
      const left = await readExtraction(options.left, max); provenance.push(snapshotProof(left.snapshot));
      const right = await readExtraction(options.right, max); provenance.push(snapshotProof(right.snapshot));
      const differences = [];
      for (const id of [...new Set([...left.records.keys(), ...right.records.keys()])].sort()) {
        const a = left.records.get(id), b = right.records.get(id);
        if (!a || !b) { differences.push({ occurrenceId: id, kind: a ? 'removed' : 'added' }); continue; }
        if (snapshotStatus(left, a) === snapshotStatus(right, b) && (a.implementationStatus !== b.implementationStatus || a.catalogStepText !== b.catalogStepText || canonicalJSON(a.mapping) !== canonicalJSON(b.mapping))) {
          return envelope('occurrence', action, { outcome: 'mismatch', provenance, diagnostics: [{ code: 'snapshot-content-mismatch', occurrenceId: id }], data: { trustedComparison: false, differences: [] } });
        }
        const delta = changes(a, b);
        if (delta.length) differences.push({ occurrenceId: id, kind: 'changed', changes: delta });
      }
      const facts = v => ({ sourceCommit: v.metadata.sourceCommit, catalogSha256: v.metadata.catalogSha256, catalogSnapshots: v.metadata.catalogSnapshots ?? [], sourceFiles: [...v.sourceFiles].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0), catalogStepRecords: [...v.catalogStepRecords].sort((a, b) => String(a.catalogPointer).localeCompare(String(b.catalogPointer), 'en')) });
      const metadata = changes(facts(left.value), facts(right.value));
      const supplemental = changes(left.value.supplementalImplementationWork ?? [], right.value.supplementalImplementationWork ?? [], '/supplementalImplementationWork');
      // Definitions and selected usages are keyed by stable identity, not positions.
      const defs = v => Object.fromEntries(v.definitions.map(d => [d.definitionId, { ...d, selectedUsages: Object.fromEntries(d.selectedUsages.map(u => [u.occurrenceId, u])) }]));
      const definitions = changes(defs(left.value), defs(right.value), '/definitions');
      const all = [...differences, ...metadata, ...supplemental, ...definitions];
      return envelope('occurrence', action, { outcome: all.length ? 'mismatch' : 'success', provenance, data: { differences: all, sourceIdentity: { left: left.contractIdentity, right: right.contractIdentity }, trustedComparison: true, interpretation: 'Recorded facts only; opaque additive history is compared, not promoted or resolved' } });
    }
    if (!['resolve', 'list'].includes(action)) fail('invalid-usage', 'Unknown occurrence action');
    const extraction = await readExtraction(options.input, max); provenance.push(snapshotProof(extraction.snapshot));
    const catalog = await readCatalog(options.catalog, max, (value, schema, hash, inputHash) => validateCached(value, schema, hash, { options, adapters: context.adapters, inputHash, protectedPaths: [extraction.snapshot.path, options.catalog], mutation })); provenance.push(snapshotProof(catalog.snapshot), { contractIdentity: extraction.contractIdentity }, { contractIdentity: catalog.contractIdentity });
    if (action === 'list') for (const r of catalog.records.values()) if (r.classification === 'specified' && r.mapping?.status === 'in_progress' && !extraction.records.has(r.occurrenceId)) fail('missing-occurrence', 'Selected current catalog mapping is absent from extraction inventory');
    const candidates = action === 'resolve' ? [extraction.records.get(`${options['scenario-id']}/${options['step-index']}`)] : [...extraction.records.values()].sort(sort);
    if (candidates.some(r => !r)) fail('missing-occurrence', 'Exact requested occurrence is absent');
    const rows = [];
    for (const r of candidates) {
      const j = joinOccurrence(extraction, catalog, r.occurrenceId);
      if (action === 'list' && (j.current.classification !== 'specified' || j.current.mapping?.status !== 'in_progress')) continue;
      const sources = await proveSources(extraction, r, j.definition, options); provenance.push(...sources);
      rows.push({ occurrenceId: r.occurrenceId, occurrence: r.occurrence, widget: r.widget, definitionId: r.definitionId, sourceStepId: r.sourceStepId, bindingId: r.bindingId, sourceText: r.sourceText, featureLocation: r.featureLocation, bindingSourceLocation: r.bindingSourceLocation, registrationSourceLocation: j.definition.sourceLocation, adapterFile: r.adapterFile, catalogPointers: { step: j.current.stepPointer, occurrence: j.current.occurrencePointer, implementation: j.current.mappingPointer ?? null }, catalogHash: catalog.snapshot.sha256, catalogSnapshotRoles: j.snapshotRoles, historicalCatalogReferences: j.usage.catalogReferences ?? [], status: { scenarioSpecification: j.current.classification, implementationStatus: j.current.mapping?.status ?? null, historicalVerification: j.current.step.verification, latestRecordedResultByCase: j.current.latestRecordedResultByCase, sourceExecution: r.implementationWork?.scenarioExecution ?? null, qualification: r.implementationWork?.helperQualification ?? null, helperOnly: null, prerequisites: 'unproven', targetOutcome: null, completeDeliverable: 'unproven' } });
    }
    const widgets = [...new Set(rows.map(r => r.widget))].sort().map(widget => { const r = rows.filter(v => v.widget === widget); return { widget, occurrences: r.length, sourceSteps: new Set(r.map(v => v.sourceStepId)).size, definitions: new Set(r.map(v => v.definitionId)).size }; });
    return envelope('occurrence', action, { provenance, diagnostics: catalog.findings, data: action === 'resolve' ? rows[0] : { occurrences: rows, counts: { occurrences: rows.length, sourceSteps: new Set(rows.map(r => r.sourceStepId)).size, definitions: new Set(rows.map(r => r.definitionId)).size }, perWidget: widgets, perWidgetOverlap: 'Definition and source-step counts may overlap across widgets; do not sum them' } });
  } catch (e) {
    const cleanup = mutationCleanupDiagnostic(e);
    return envelope('occurrence', action, { outcome: cleanup ? 'denied' : e instanceof KitError && e.exitCode === 1 ? 'mismatch' : e instanceof KitError && ['mutation-denied', 'recovery-required'].includes(e.code) ? 'denied' : 'unavailable', provenance, diagnostics: mutation.diagnostics(e), data: completedMutationData(mutation, e) });
  }
}

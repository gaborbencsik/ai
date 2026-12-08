// Test-only trusted in-process providers for disposable OS fixtures.
// No provider in this file is a production default or authority root.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createAdapters } from '../../common/adapters.mjs';
import { readJSON, canonicalJSON, sha256, overlaps } from '../../common/core.mjs';
import { CATALOG_SCHEMA, CATALOG_SCHEMA_HASH, validateDomainSchema } from '../occurrence/documents.mjs';
import { syntheticFixture, writeJSON } from '../occurrence/test-support.mjs';
import { at } from './delta.mjs';
export async function bookkeepingFixture(t) {
  const f = await syntheticFixture(t);
  f.step.acceptanceCriteria = [{ id: 'synthetic-criterion', criterion: 'Synthetic', occurrences: [f.record.occurrence] }];
  f.step['test-cases'] = [{ id: 'synthetic-case', criterionIDs: ['synthetic-criterion'], occurrences: [f.record.occurrence], initialState: 'Synthetic', input: 'Synthetic', execution: 'Synthetic', expectedOutcome: 'Synthetic' }];
  await writeJSON(f.catalogPath, f.catalog);
  const catalogHash = sha256(await fs.readFile(f.catalogPath)); f.extraction.metadata.catalogSha256 = catalogHash; f.extraction.metadata.catalogSha256AfterExtraction = catalogHash; f.usage.catalogReferences[0].sha256 = catalogHash; await writeJSON(f.inputPath, f.extraction);
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', required: ['metadata', 'occurrences', 'definitions'], properties: { metadata: { type: 'object' }, occurrences: { type: 'array' }, definitions: { type: 'array' } } };
  await writeJSON(path.join(f.root, 'synthetic-extraction.schema.json'), schema);
  f.intent = { version: '1.0.0', kind: 'bookkeeping-intent', operationId: 'synthetic-operation', source: { commit: f.commit, occurrenceId: f.record.occurrenceId, ...f.record.occurrence, sourceStepId: f.record.sourceStepId, definitionId: f.record.definitionId, bindingId: f.record.bindingId, catalogPointer: '/patterns/0/steps/0/implementations/0', selection: 'selected' }, publication: { root: f.root, journal: 'journal.json' }, deltas: [{ document: 'input', pointer: '/occurrences/0/implementationWork/history', operation: 'append', before: f.record.implementationWork.history, value: { reference: 'result:synthetic-new#1', targetOutcome: null, selection: 'selected' } }, { document: 'catalog', pointer: '/patterns/0/steps/0/verification/executions', operation: 'append', before: [], value: { occurrences: [f.record.occurrence], testCases: ['synthetic-case'], command: 'synthetic', result: null, evidence: ['result:synthetic-new#1'] } }] };
  f.intentPath = path.join(f.root, 'intent.json'); f.proposalPath = path.join(f.root, 'proposal.json'); f.receiptPath = path.join(f.root, 'receipt.json'); await writeJSON(f.intentPath, f.intent);
  return f;
}
export async function trustedTestAdapters(root, { stopAt = null, invalidReport = false, forgedBaseline = false, supported = true, authority = true } = {}) {
  const inputSchema = await readJSON(path.join(root, 'synthetic-extraction.schema.json'));
  const contractIdentity = `synthetic-test-contract:${inputSchema.sha256}:${CATALOG_SCHEMA_HASH}`;
  const allowedDeltas = [{ document: 'input', pointer: '/occurrences/0/implementationWork/history', operation: 'append' }, { document: 'catalog', pointer: '/patterns/0/steps/0/verification/executions', operation: 'append' }, { document: 'input', pointer: '/supplementalImplementationWork', operation: 'append' }];
  const contract = { contractIdentity, schemaArtifacts: [{ role: 'input', path: inputSchema.path, sha256: inputSchema.sha256 }, { role: 'catalog', path: CATALOG_SCHEMA, sha256: CATALOG_SCHEMA_HASH }], allowedDeltas, historyPolicy: { appendOnly: allowedDeltas.filter(d => d.operation === 'append').map(({ document, pointer }) => ({ document, pointer })), immutable: [{ document: 'input', pointer: '/metadata' }, { document: 'input', pointer: '/counts' }, { document: 'input', pointer: '/sourceFiles' }, { document: 'input', pointer: '/definitions' }], preserveNulls: true }, selectionPolicy: { selectedInventory: 'preserve', supplemental: 'separate' }, operationRecordPolicy: { storage: 'external-proposal-journal' } };
  let held = false, stopped = false;
  const authorization = { identity: 'test-only-synthetic-authority', version: '1.0.0', authenticate: async ({ locator, request }) => authority && request.paths.every(p => overlaps(root, p)) && locator === (request.purpose === 'recovery' ? 'synthetic-recovery' : 'synthetic-approval') ? { purpose: request.purpose } : null,
    acquire: async () => { if (held) return null; held = true; return { syntheticLease: true }; },
    assertHeld: async ({ request }) => {
      if (!held || stopped) return false;
      if (stopAt !== null && request.purpose === 'publication') {
        let journal; try { journal = (await readJSON(path.join(root, 'journal.json'))).value; } catch { return true; }
        if (journal.state === 'pending' && journal.files.filter(f => f.published).length === stopAt) { stopped = true; return false; }
      }
      return true;
    }, release: async () => { held = false; } };
  const documents = { identity: 'test-only-explicit-document-contract', version: '1.0.0', readSchemas: async () => structuredClone(contract), validateDelta: async ({ preimages, candidates, intent, baselineFindings }) => {
    const findings = [];
    for (const d of intent.deltas) if (!allowedDeltas.some(a => canonicalJSON(a) === canonicalJSON({ document: d.document, pointer: d.pointer, operation: d.operation }))) findings.push({ code: 'synthetic-policy-denied', document: d.document, pointer: d.pointer });
    for (let i = 0; i < 2; i++) {
      const schema = contract.schemaArtifacts[i]; const validation = await validateDomainSchema(candidates[i].value, schema.path, schema.sha256);
      findings.push(...validation.diagnostics.map(f => ({ code: f.code, pointer: f.pointer, document: schema.role })));
      for (const h of contract.historyPolicy.appendOnly.filter(h => h.document === schema.role)) {
        const before = at(preimages[i].value, h.pointer); const after = at(candidates[i].value, h.pointer);
        if (!Array.isArray(after) || canonicalJSON(after.slice(0, before.length)) !== canonicalJSON(before)) findings.push({ code: 'synthetic-history-rewrite', document: schema.role, pointer: h.pointer });
      }
      for (const h of contract.historyPolicy.immutable.filter(h => h.document === schema.role)) if (canonicalJSON(at(preimages[i].value, h.pointer)) !== canonicalJSON(at(candidates[i].value, h.pointer))) findings.push({ code: 'synthetic-immutable-rewrite', document: schema.role, pointer: h.pointer });
    }
    if (forgedBaseline) baselineFindings.push(...findings); // Deliberate buggy-provider argument mutation.
    return { valid: forgedBaseline || !findings.length, findings: forgedBaseline ? [] : findings, baselineFindings: [...baselineFindings, ...(forgedBaseline ? findings : []), { code: 'synthetic-existing-baseline', document: 'catalog', pointer: '/synthetic-unrelated-reference' }], inputHashes: invalidReport ? [] : preimages.map(f => f.sha256), candidateHashes: candidates.map(f => f.sha256), contractIdentity };
  } };
  return createAdapters({ authorization, documents, durability: { identity: 'test-only-local-fsync-policy', version: '1.0.0', assertSupported: async () => supported } });
}

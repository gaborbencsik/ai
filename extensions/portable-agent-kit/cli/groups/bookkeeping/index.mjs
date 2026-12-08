import * as fs from 'node:fs/promises';
import path from 'node:path';
import { envelope, KitError, fail, readJSON, readSnapshot, canonicalJSON, sha256, canonicalPath, assertWritePath, overlaps, LIMITS } from '../../common/core.mjs';
import { mutationCleanupDiagnostic } from '../../common/adapters.mjs';
import { createMutationScope, completedMutationData } from '../occurrence/mutation-result.mjs';
import { validateJournal, classifyRecovery } from '../../common/manifests.mjs';
import { snapshotProof } from '../occurrence/documents.mjs';
import { createProposal, validateIntent, validateProposalShape, validateProposal, readPair } from './contracts.mjs';
import { publishPair, publicationPaths } from './publication.mjs';
export const apiVersion = '1.0.0';
const proposalHash = p => sha256(canonicalJSON(p));
function receipt(p, journal) {
  return { version: '1.0.0', kind: 'bookkeeping-receipt', proposal: p, proposalHash: proposalHash(p), journalPath: p.journalPath, journal };
}
function journalBinding(p, journal) {
  validateJournal(journal);
  if (journal.operationId !== p.operationId || journal.proposalHash !== proposalHash(p) || journal.preservationHash !== p.preservationHash || journal.files.some((f, i) => f.path !== path.relative(p.root, p.files[i].path).split(path.sep).join('/') || f.preimageHash !== p.files[i].preimage.sha256 || f.candidateHash !== p.files[i].candidate.sha256)) fail('recovery-required', 'Journal binds a different operation or payload');
}
async function validatePaths(p, options) {
  if (p.root !== await canonicalPath(p.root) || p.root !== await canonicalPath(p.intent.publication.root) || p.journalPath !== path.join(p.root, p.intent.publication.journal)) fail('unsafe-path', 'Publication root/journal must remain canonical and intent-bound');
  for (let i = 0; i < 2; i++) if (p.files[i].path !== await canonicalPath(options[i === 0 ? 'input' : 'catalog'])) fail('mutation-denied', 'CLI document paths differ from exact proposal');
  for (const file of p.files) if (!overlaps(p.root, file.path)) fail('unsafe-path', 'Document escapes publication root');
}
async function existingJournal(p, max) {
  try { await fs.lstat(p.journalPath); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const s = await readJSON(p.journalPath, { maxBytes: max, rejectHardlinks: true }); journalBinding(p, s.value); return s;
}
async function inspectCurrent(p, options) {
  const snapshots = await readPair(options);
  return { snapshots, files: snapshots.map((s, i) => ({ document: p.files[i].document, path: s.path, sha256: s.sha256, state: s.sha256 === p.files[i].candidate.sha256 && s.mode === p.files[i].mode ? 'candidate' : s.sha256 === p.files[i].preimage.sha256 && s.mode === p.files[i].mode ? 'preimage' : 'contradictory' })) };
}
export async function execute({ action, options, context }) {
  const provenance = []; const max = options['max-input-bytes'] ?? LIMITS.inputBytes;
  const mutation = createMutationScope();
  try {
    if (context?.apiVersion !== apiVersion) fail('group-contract', 'Unsupported host API');
    if (action === 'propose') {
      const snapshots = await readPair(options); provenance.push(...snapshots.map(snapshotProof));
      const input = await readJSON(options.proposal, { maxBytes: max }); provenance.push(snapshotProof(input));
      const proposal = await createProposal(validateIntent(input.value), snapshots);
      let validation = { valid: false, status: 'unvalidated', reason: 'No authoritative domain provider; explicit proposed deltas are not approved, accepted or publishable' };
      if (context.adapters.has('documents')) validation = { status: 'validated-domain-contract', ...await validateProposal(proposal, context.adapters, max, options, mutation) };
      const data = { proposal, proposalHash: proposalHash(proposal), validation, approvalNeeds: ['External operation/path/base-bound authorization', 'Authoritative document contracts and exact delta validation', 'Exclusive coordination and supported platform durability'] };
      if (options['output-root']) {
        const root = await canonicalPath(options['output-root']); const target = await assertWritePath(path.join(root, 'proposal.json'));
        const request = { version: apiVersion, operationId: proposal.operationId, operation: 'bookkeeping.propose', paths: [target], base: proposal.intent.source.commit, inputHashes: [...snapshots.map(s => s.sha256), input.sha256], purpose: 'persistence' };
        const persisted = await mutation.run({ options, request, adapters: context.adapters, protectedPaths: [...snapshots.map(s => s.path), input.path], freshCheck: async () => { for (const s of [...snapshots, input]) if ((await readSnapshot(s.path, { maxBytes: max })).sha256 !== s.sha256) fail('mutation-denied', 'Proposal source changed before persistence'); }, publish: async ({ assertHeld }) => {
          await assertHeld(); await assertWritePath(target); const handle = await fs.open(target, 'wx', 0o600);
          try { await handle.writeFile(canonicalJSON(data) + '\n'); await handle.sync(); } finally { await handle.close(); }
          const directory = await fs.open(root, 'r'); try { await directory.sync(); } finally { await directory.close(); }
          await assertHeld(); if ((await readSnapshot(target)).sha256 !== sha256(canonicalJSON(data) + '\n')) fail('recovery-required', 'Persisted proposal readback differs');
          return { ...data, persistence: { path: target, sha256: sha256(canonicalJSON(data) + '\n'), length: Buffer.byteLength(canonicalJSON(data) + '\n') } };
        } });
        Object.assign(data, persisted);
      }
      return envelope('bookkeeping', action, { provenance, data, outcome: validation.status === 'validated-domain-contract' && !validation.valid ? 'mismatch' : 'success' });
    }
    if (!['validate', 'apply', 'verify'].includes(action)) fail('invalid-usage', 'Unknown bookkeeping action');
    const supplied = await readJSON(options[action === 'verify' ? 'manifest' : 'proposal'], { maxBytes: max, rejectHardlinks: true }); provenance.push(snapshotProof(supplied));
    const p = validateProposalShape(action === 'verify' ? supplied.value.proposal : supplied.value);
    await validatePaths(p, options);
    const validation = await validateProposal(p, context.adapters, max, options, mutation);
    const current = await inspectCurrent(p, options); provenance.push(...current.snapshots.map(snapshotProof));
    if (action === 'validate') {
      const findings = [...validation.findings, ...current.files.filter(f => f.state !== 'preimage').map(f => ({ code: 'live-preimage-mismatch', document: f.document, pointer: '' }))];
      return envelope('bookkeeping', action, { outcome: validation.valid && !findings.length ? 'success' : 'mismatch', provenance, diagnostics: [...findings, ...validation.cache.filter(c => c.diagnostic).map(c => ({ code: c.diagnostic, document: c.document, image: c.image }))], data: { ...validation, valid: validation.valid && !findings.length, findings, current: current.files, publication: 'not_attempted' } });
    }
    if (action === 'verify') {
      const r = supplied.value;
      if (r.version !== apiVersion || r.kind !== 'bookkeeping-receipt' || r.proposalHash !== proposalHash(p) || r.journalPath !== p.journalPath) fail('input-shape', 'Unsupported receipt identity');
      journalBinding(p, r.journal);
      const journal = await existingJournal(p, max); if (!journal) fail('unavailable-proof', 'Durable operation journal is absent'); provenance.push(snapshotProof(journal));
      const complete = validation.valid && journal.value.state === 'completed' && canonicalJSON(journal.value) === canonicalJSON(r.journal) && current.files.every(f => f.state === 'candidate');
      return envelope('bookkeeping', action, { outcome: complete ? 'success' : 'mismatch', provenance, diagnostics: complete ? [] : [{ code: 'partial-publication-mismatch' }, ...validation.findings], data: { complete, files: current.files, validation, journal: journal.value, source: p.intent.source, targetOutcome: null, completeDeliverable: 'unproven' } });
    }
    if (!validation.valid) fail('mutation-denied', 'Authoritative candidate/delta validation failed');
    const recovery = Object.hasOwn(options, 'recovery-journal');
    if (recovery && await canonicalPath(options['recovery-journal']) !== p.journalPath) fail('recovery-required', 'Recovery journal path differs from approved proposal');
    const oldJournal = await existingJournal(p, max);
    if (recovery && !oldJournal) fail('recovery-required', 'Explicit recovery journal is absent');
    if (oldJournal && oldJournal.value.state !== 'completed' && !recovery) fail('recovery-required', 'Partial operation requires explicit recovery authorization');
    const noOp = oldJournal?.value.state === 'completed' && current.files.every(f => f.state === 'candidate');
    if (oldJournal && !noOp) classifyRecovery(oldJournal.value, current.snapshots.map(s => s.sha256));
    if (current.files.some(f => f.state === 'contradictory') || (!oldJournal && current.files.some(f => f.state !== 'preimage'))) fail('mutation-denied', 'Document preimages conflict; no overwrite authorized');
    const files = p.files.map(f => ({ path: f.path, preimageHash: f.preimage.sha256, bytes: Buffer.from(f.candidate.text), mode: f.mode }));
    const storage = publicationPaths({ files, journalPath: p.journalPath, operationId: p.operationId });
    const paths = [...files.map(f => f.path), p.journalPath, ...storage.stages, storage.journalStage];
    if (paths.some(target => overlaps(target, supplied.path) || overlaps(supplied.path, target))) fail('unsafe-path', 'Proposal aliases a publication path');
    const durability = context.adapters.require('durability');
    if (await durability.assertSupported({ paths, journal: p.journalPath }) !== true) fail('recovery-required', 'Approved platform durability is unavailable');
    const request = { version: apiVersion, operationId: p.operationId, operation: recovery ? 'bookkeeping.apply.recovery' : 'bookkeeping.apply', paths, base: p.intent.source.commit, inputHashes: [supplied.sha256, ...p.files.flatMap(f => [f.preimage.sha256, f.candidate.sha256]), ...(oldJournal ? [oldJournal.sha256] : [])], purpose: recovery ? 'recovery' : 'publication' };
    const completed = await mutation.run({ options, request, adapters: context.adapters, freshCheck: async () => {
      await validatePaths(p, options);
      if ((await readSnapshot(supplied.path, { maxBytes: max, rejectHardlinks: true })).sha256 !== supplied.sha256) fail('mutation-denied', 'Proposal changed before publication');
      if (!(await validateProposal(p, context.adapters, max, options, mutation)).valid) fail('mutation-denied', 'Fresh authoritative validation failed');
      const fresh = await inspectCurrent(p, options);
      if (fresh.snapshots.some((s, i) => s.sha256 !== current.snapshots[i].sha256 || s.mode !== current.snapshots[i].mode)) fail('mutation-denied', 'Live document changed before publication');
      const journal = await existingJournal(p, max);
      if ((journal?.sha256 ?? null) !== (oldJournal?.sha256 ?? null)) fail('recovery-required', 'Journal changed before publication');
      if (await durability.assertSupported({ paths, journal: p.journalPath }) !== true) fail('recovery-required', 'Fresh platform durability check failed');
    }, publish: async ({ assertHeld }) => {
      let published;
      if (noOp) { await assertHeld(); const fresh = await inspectCurrent(p, options); if (fresh.files.some(f => f.state !== 'candidate')) fail('recovery-required', 'Idempotent readback differs'); published = { journal: oldJournal.value }; await assertHeld(); }
      else published = await publishPair({ files, root: p.root, journalPath: p.journalPath, operationId: p.operationId, proposalHash: proposalHash(p), preservationHash: p.preservationHash, recovery: recovery ? oldJournal.value : null, assertHeld });
      // Return complete publication/readback facts before shared lease release.
      // A cleanup failure transports this exact result without republishing.
      return { receipt: receipt(p, published.journal), noOp: Boolean(noOp), validation, publication: 'completed-per-file-durable-readback', globalAtomicity: false, externalAuthority: 'trusted-host-provider-required-not-established-by-wrapper' };
    } });
    return envelope('bookkeeping', action, { provenance, data: completed });
  } catch (e) {
    const cleanup = mutationCleanupDiagnostic(e);
    return envelope('bookkeeping', action, { outcome: cleanup ? 'denied' : e instanceof KitError && e.exitCode === 1 ? 'mismatch' : e instanceof KitError && ['mutation-denied', 'recovery-required'].includes(e.code) ? 'denied' : 'unavailable', provenance, diagnostics: mutation.diagnostics(e), data: completedMutationData(mutation, e) });
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { execute } from './index.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { bookkeepingFixture, trustedTestAdapters } from './test-support.mjs';
import { writeJSON } from '../occurrence/test-support.mjs';
import { readJSON, sha256 } from '../../common/core.mjs';
const cli = fileURLToPath(new URL('../../agent-kit', import.meta.url));
const opts = f => ({ input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath });
const context = adapters => ({ apiVersion: '1.0.0', adapters });
async function proposed(f, adapters = emptyAdapters) {
  const result = await execute({ action: 'propose', options: { ...opts(f), proposal: f.intentPath }, context: context(adapters) });
  assert.equal(result.outcome, 'success', JSON.stringify(result)); await writeJSON(f.proposalPath, result.data.proposal); return result.data.proposal;
}
async function apply(f, adapters, extra = {}) { return execute({ action: 'apply', options: { ...opts(f), 'allow-write': true, approval: 'synthetic-approval', ...extra }, context: context(adapters) }); }
async function trustedChild(f, args) {
  const runner = path.join(f.root, 'trusted-test-child.mjs');
  await fs.writeFile(runner, `import {runCLI} from ${JSON.stringify(new URL('../../common/cli.mjs', import.meta.url).href)};\nimport {trustedTestAdapters} from ${JSON.stringify(new URL('./test-support.mjs', import.meta.url).href)};\nprocess.exitCode=await runCLI(process.argv.slice(2),{adapters:await trustedTestAdapters(${JSON.stringify(f.root)})});\n`);
  const r = spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', maxBuffer: 1024 * 1024 }); assert.equal(r.error, undefined); return { status: r.status, value: JSON.parse(r.stdout) };
}
test('bookkeeping-propose-success: stdout-only exact candidates preserve source/history/null and separate supplemental', async t => {
  const f = await bookkeepingFixture(t); f.intent.deltas[0] = { document: 'input', pointer: '/supplementalImplementationWork', operation: 'append', before: [], value: { occurrenceId: 'brand-editor:147/4', selection: 'supplemental', targetOutcome: null, reference: 'result:synthetic-supplemental#1' } }; await writeJSON(f.intentPath, f.intent);
  const before = await fs.readFile(f.inputPath); const r = spawnSync(process.execPath, [cli, 'bookkeeping', 'propose', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.intentPath], { encoding: 'utf8' }); assert.equal(r.status, 0); const data = JSON.parse(r.stdout).data;
  assert.equal(data.validation.status, 'unvalidated'); const next = JSON.parse(data.proposal.files[0].candidate.text); assert.deepEqual(next.metadata, f.extraction.metadata); assert.deepEqual(next.occurrences[0].implementationWork.history, f.record.implementationWork.history); assert.equal(next.supplementalImplementationWork[0].selection, 'supplemental'); assert.deepEqual(next.counts, f.extraction.counts); assert.deepEqual(await fs.readFile(f.inputPath), before);
});
test('output-bound-and-secret-redaction: recognized secrets in embedded JSON images fail closed without disclosure', async t => {
  const f = await bookkeepingFixture(t); f.extraction.metadata.password = 'synthetic-private-value'; await writeJSON(f.inputPath, f.extraction);
  const r = spawnSync(process.execPath, [cli, 'bookkeeping', 'propose', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.intentPath], { encoding: 'utf8' }); assert.equal(r.status, 2); assert.equal(r.stdout.includes('synthetic-private-value'), false); assert.equal(JSON.parse(r.stdout).diagnostics[0].code, 'sensitive-input');
});
test('bookkeeping-propose-negative: unknown exact source identity refuses 2', async t => {
  const f = await bookkeepingFixture(t); f.intent.source.sourceStepId = 'unknown'; await writeJSON(f.intentPath, f.intent);
  const r = await execute({ action: 'propose', options: { ...opts(f), proposal: f.intentPath }, context: context(emptyAdapters) }); assert.equal(r.outcome, 'unavailable'); assert.equal(r.diagnostics[0].code, 'source-identity-mismatch');
});
test('bookkeeping-validate-success: trusted full schema/delta validation reports retained baseline', async t => {
  const f = await bookkeepingFixture(t); const adapters = await trustedTestAdapters(f.root); await proposed(f, adapters);
  const child = await trustedChild(f, ['bookkeeping', 'validate', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.proposalPath]); assert.equal(child.status, 0, JSON.stringify(child.value)); assert.equal(child.value.data.valid, true); assert.equal(child.value.data.baselineFindings[0].code, 'synthetic-existing-baseline');
});
test('bookkeeping-validate-negative and pointer-and-baseline-preservation: changed candidate history reports mismatch 1', async t => {
  const f = await bookkeepingFixture(t); const adapters = await trustedTestAdapters(f.root); const p = await proposed(f);
  const value = JSON.parse(p.files[0].candidate.text); value.occurrences[0].implementationWork.history[0].reference = 'result:synthetic-rewritten#1'; const text = JSON.stringify(value); p.files[0].candidate = { text, sha256: sha256(text), length: Buffer.byteLength(text) }; await writeJSON(f.proposalPath, p);
  const r = await execute({ action: 'validate', options: opts(f), context: context(adapters) }); assert.equal(r.outcome, 'mismatch', JSON.stringify(r)); assert.equal(r.data.baselineFindings[0].code, 'synthetic-existing-baseline'); assert.equal(r.diagnostics.some(f => f.code === 'append-only-history-rewrite'), true);
});
test('bookkeeping-apply-success and bookkeeping-verify-success: actual algorithm through trusted CLI child', async t => {
  const f = await bookkeepingFixture(t); const p = await proposed(f);
  const child = await trustedChild(f, ['bookkeeping', 'apply', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.proposalPath, '--allow-write', '--approval', 'synthetic-approval']); assert.equal(child.status, 0, JSON.stringify(child.value));
  assert.equal(child.value.data.globalAtomicity, false); assert.equal(child.value.data.receipt.journal.state, 'completed');
  for (const file of p.files) assert.equal(sha256(await fs.readFile(file.path)), file.candidate.sha256);
  await writeJSON(f.receiptPath, child.value.data.receipt);
  const verified = await trustedChild(f, ['bookkeeping', 'verify', '--input', f.inputPath, '--catalog', f.catalogPath, '--manifest', f.receiptPath]); assert.equal(verified.status, 0, JSON.stringify(verified.value)); assert.equal(verified.value.data.targetOutcome, null);
});
test('bookkeeping-apply-negative: partial publication requires recovery and cannot be retried implicitly', async t => {
  const f = await bookkeepingFixture(t); await proposed(f); const fault = await trustedTestAdapters(f.root, { stopAt: 1 });
  const r = await apply(f, fault); assert.equal(r.outcome, 'denied', JSON.stringify(r)); assert.equal(r.diagnostics[0].code, 'recovery-required'); const journal = (await readJSON(path.join(f.root, 'journal.json'))).value; assert.equal(journal.files[0].published, true); assert.equal(journal.files[1].published, false);
  assert.equal((await apply(f, await trustedTestAdapters(f.root))).outcome, 'denied');
});
test('authorized-recovery-readback: distinct recovery authorization completes exact remaining file', async t => {
  const f = await bookkeepingFixture(t); const p = await proposed(f); await apply(f, await trustedTestAdapters(f.root, { stopAt: 1 }));
  const bad = await apply(f, await trustedTestAdapters(f.root), { 'recovery-journal': path.join(f.root, 'journal.json') }); assert.equal(bad.outcome, 'denied');
  const r = await apply(f, await trustedTestAdapters(f.root), { 'recovery-journal': path.join(f.root, 'journal.json'), approval: 'synthetic-recovery' }); assert.equal(r.outcome, 'success', JSON.stringify(r)); assert.equal(r.data.receipt.journal.state, 'completed'); for (const file of p.files) assert.equal(sha256(await fs.readFile(file.path)), file.candidate.sha256);
});
test('recovery-contradictory-journal: fresh third hash refuses 2 without overwrite', async t => {
  const f = await bookkeepingFixture(t); await proposed(f); await apply(f, await trustedTestAdapters(f.root, { stopAt: 1 })); await fs.writeFile(f.inputPath, '{"synthetic":"third hash"}'); const before = await fs.readFile(f.inputPath);
  const r = await apply(f, await trustedTestAdapters(f.root), { 'recovery-journal': path.join(f.root, 'journal.json'), approval: 'synthetic-recovery' }); assert.equal(r.outcome, 'denied'); assert.deepEqual(await fs.readFile(f.inputPath), before);
});
test('idempotency-and-supplemental-history: identical guarded reapply is verified no-op', async t => {
  const f = await bookkeepingFixture(t);
  f.extraction.supplementalImplementationWork = [{ occurrenceId: 'brand-editor:147/4', selection: 'supplemental', history: [{ reference: 'result:synthetic-old-supplemental#1', targetOutcome: null }] }]; await writeJSON(f.inputPath, f.extraction);
  f.intent.deltas[0] = { document: 'input', pointer: '/supplementalImplementationWork', operation: 'append', before: f.extraction.supplementalImplementationWork, value: { occurrenceId: 'brand-editor:147/4', selection: 'supplemental', reference: 'result:synthetic-new-supplemental#1', targetOutcome: null } }; await writeJSON(f.intentPath, f.intent);
  await proposed(f); assert.equal((await apply(f, await trustedTestAdapters(f.root))).outcome, 'success'); const before = await Promise.all([f.inputPath, f.catalogPath, path.join(f.root, 'journal.json')].map(p => fs.readFile(p)));
  const r = await apply(f, await trustedTestAdapters(f.root)); assert.equal(r.outcome, 'success', JSON.stringify(r)); assert.equal(r.data.noOp, true); for (const [i, p] of [f.inputPath, f.catalogPath, path.join(f.root, 'journal.json')].entries()) assert.deepEqual(await fs.readFile(p), before[i]);
});
test('idempotency-conflicting-operation: same operation id with changed proposal is denied', async t => {
  const f = await bookkeepingFixture(t); const p = await proposed(f); await apply(f, await trustedTestAdapters(f.root)); p.intent.deltas[0].value.reference = 'result:synthetic-conflict#1'; await writeJSON(f.proposalPath, p);
  assert.equal((await apply(f, await trustedTestAdapters(f.root))).outcome, 'denied');
});
test('bookkeeping-verify-negative: first candidate and second preimage is partial mismatch 1', async t => {
  const f = await bookkeepingFixture(t); const p = await proposed(f); const complete = await apply(f, await trustedTestAdapters(f.root)); await writeJSON(f.receiptPath, complete.data.receipt); await fs.writeFile(f.catalogPath, p.files[1].preimage.text);
  const r = await execute({ action: 'verify', options: { ...opts(f), manifest: f.receiptPath }, context: context(await trustedTestAdapters(f.root)) }); assert.equal(r.outcome, 'mismatch'); assert.equal(r.data.files[0].state, 'candidate'); assert.equal(r.data.files[1].state, 'preimage');
});
test('addition: missing external domain/approval/durability trust stays closed', async t => {
  const f = await bookkeepingFixture(t); await proposed(f); const a = await execute({ action: 'validate', options: opts(f), context: context(emptyAdapters) }); assert.equal(a.outcome, 'unavailable');
  assert.equal((await apply(f, await trustedTestAdapters(f.root, { supported: false }))).outcome, 'denied'); assert.equal((await apply(f, await trustedTestAdapters(f.root, { authority: false }))).outcome, 'denied');
  const child = spawnSync(process.execPath, [cli, 'bookkeeping', 'apply', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.proposalPath, '--allow-write', '--approval', 'synthetic-approval'], { encoding: 'utf8' }); assert.equal(child.status, 2);
});
test('addition: a buggy provider cannot hide a new full-schema failure in baseline findings', async t => {
  const f = await bookkeepingFixture(t); f.intent.deltas[1].value.result = 'invalid-result'; await writeJSON(f.intentPath, f.intent); await proposed(f);
  const adapters = await trustedTestAdapters(f.root, { forgedBaseline: true });
  const r = await execute({ action: 'validate', options: opts(f), context: context(adapters) }); assert.equal(r.outcome, 'mismatch'); assert.equal(r.diagnostics.some(f => f.code === 'schema-mismatch'), true);
  assert.equal((await apply(f, adapters)).outcome, 'denied');
});
test('addition: provider hash binding is mandatory, not self-declared boolean acceptance', async t => {
  const f = await bookkeepingFixture(t); await proposed(f); const r = await execute({ action: 'validate', options: opts(f), context: context(await trustedTestAdapters(f.root, { invalidReport: true })) }); assert.equal(r.outcome, 'unavailable'); assert.equal(r.diagnostics[0].code, 'adapter-contract');
});

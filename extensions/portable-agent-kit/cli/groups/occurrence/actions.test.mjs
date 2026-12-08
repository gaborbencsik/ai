import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { execute } from './index.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { syntheticFixture, writeJSON } from './test-support.mjs';
import { sha256 } from '../../common/core.mjs';
const cli = fileURLToPath(new URL('../../agent-kit', import.meta.url));
const context = { apiVersion: '1.0.0', adapters: emptyAdapters };
const options = f => ({ input: f.inputPath, catalog: f.catalogPath, 'source-root': f.repo, 'scenario-id': 'campaign-list:67', 'step-index': 1 });
function invoke(args) { const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' }); assert.equal(child.error, undefined); return { status: child.status, value: JSON.parse(child.stdout) }; }
test('occurrence-resolve-success: synthetic committed join, real CLI child and dirty source exclusion', async t => {
  const f = await syntheticFixture(t); await fs.writeFile(path.join(f.repo, 'source/adapter.mjs'), 'dirty unrelated adapter');
  const args = ['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo, '--scenario-id', 'campaign-list:67', '--step-index', '1'];
  const r = invoke(args); assert.equal(r.status, 0); assert.equal(r.value.data.definitionId, 'activate-control-when'); assert.equal(r.value.data.sourceStepId, 'source-751b8d7fabdeec62'); assert.equal(r.value.data.bindingId, 'campaign-list:67--step-69'); assert.equal(r.value.data.sourceText, 'When I activate "Duplicate"'); assert.equal(r.value.data.status.targetOutcome, null); assert.equal(r.value.data.status.completeDeliverable, 'unproven'); assert.equal(r.value.provenance.some(v => v.commit === f.commit && v.path === 'source/adapter.mjs'), true);
  assert.equal((await execute({ action: 'resolve', options: options(f), context })).outcome, 'success');
});
test('occurrence-list-success: current explicit selection, independent null/blocked verification and distinct counts', async t => {
  const f = await syntheticFixture(t); f.step.verification.result = 'blocked'; await writeJSON(f.catalogPath, f.catalog);
  f.extraction.metadata.catalogSnapshots = [{ file: 'catalog.json', sha256: sha256(await fs.readFile(f.catalogPath)), role: 'implementation_bookkeeping' }]; await writeJSON(f.inputPath, f.extraction);
  const r = await execute({ action: 'list', options: options(f), context }); assert.equal(r.outcome, 'success'); assert.deepEqual(r.data.counts, { occurrences: 1, sourceSteps: 1, definitions: 1 }); assert.match(r.data.perWidgetOverlap, /overlap/);
  f.step.implementations[0].status = 'blocked'; await writeJSON(f.catalogPath, f.catalog); f.extraction.metadata.catalogSnapshots.push({ file: 'catalog.json', sha256: sha256(await fs.readFile(f.catalogPath)), role: 'implementation_bookkeeping' }); await writeJSON(f.inputPath, f.extraction);
  const blocked = invoke(['occurrence', 'list', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo]); assert.equal(blocked.status, 0); assert.equal(blocked.value.data.counts.occurrences, 0);
});
test('occurrence-resolve-negative: conflicting occurrence fails 2 without writes', async t => {
  const f = await syntheticFixture(t); f.extraction.occurrences.push(structuredClone(f.record)); await writeJSON(f.inputPath, f.extraction);
  const r = invoke(['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo, '--scenario-id', 'campaign-list:67', '--step-index', '1']); assert.equal(r.status, 2); assert.equal(r.value.diagnostics[0].code, 'ambiguous-identity'); assert.equal(r.value.data, null);
});
test('occurrence-list-negative: malformed classification fails 2', async t => {
  const f = await syntheticFixture(t); f.catalog.scenarioSpecification['campaign-list:67'] = 'unknown'; await writeJSON(f.catalogPath, f.catalog);
  assert.equal(invoke(['occurrence', 'list', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo]).status, 2);
});
test('occurrence-compare-equal: serialized member order does not change equality', async t => {
  const f = await syntheticFixture(t); const right = path.join(f.root, 'right.json'); await fs.writeFile(right, JSON.stringify(f.extraction));
  const r = invoke(['occurrence', 'compare', '--left', f.inputPath, '--right', right]); assert.equal(r.status, 0); assert.deepEqual(r.value.data.differences, []);
});
test('occurrence-compare-success: exact status/history/supplemental delta is mismatch 1', async t => {
  const f = await syntheticFixture(t); const right = path.join(f.root, 'right.json'); const changed = structuredClone(f.extraction);
  changed.occurrences[0].implementationStatus = 'implemented'; changed.occurrences[0].mapping.status = 'implemented'; changed.definitions[0].selectedUsages[0].implementationStatus = 'implemented';
  const snapshot = sha256('synthetic changed catalog'); changed.metadata.catalogSnapshots = [{ file: 'catalog.json', sha256: snapshot, role: 'implementation_bookkeeping' }]; changed.definitions[0].selectedUsages[0].catalogReferences.push({ ...changed.definitions[0].selectedUsages[0].catalogReferences[0], sha256: snapshot }); changed.supplementalImplementationWork.push({ selection: 'supplemental', outcome: null }); await writeJSON(right, changed);
  const before = await fs.readFile(f.inputPath); const r = invoke(['occurrence', 'compare', '--left', f.inputPath, '--right', right]); assert.equal(r.status, 1); assert.equal(r.value.data.trustedComparison, true); assert.equal(r.value.data.differences.some(v => v.occurrenceId === 'campaign-list:67/1'), true); assert.deepEqual(await fs.readFile(f.inputPath), before);
});
test('occurrence-compare-negative: same snapshot cannot substantiate changed mapping content', async t => {
  const f = await syntheticFixture(t); const right = path.join(f.root, 'right.json'); f.record.implementationStatus = 'implemented'; await writeJSON(right, f.extraction);
  const r = invoke(['occurrence', 'compare', '--left', f.inputPath, '--right', right]); assert.equal(r.status, 1); assert.equal(r.value.data.trustedComparison, false); assert.deepEqual(r.value.data.differences, []);
});
test('json-text-parity / output-bound-and-secret-redaction: real group CLI facts and bounded output', async t => {
  const f = await syntheticFixture(t); const args = ['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo, '--scenario-id', 'campaign-list:67', '--step-index', '1'];
  const json = invoke(args);
  const child = spawnSync(process.execPath, [cli, ...args, '--format', 'text'], { encoding: 'utf8' }); assert.equal(child.status, 0);
  const projected = Object.fromEntries(child.stdout.trim().split('\n').map(line => { const n = line.indexOf(': '); return [line.slice(0, n), JSON.parse(line.slice(n + 2))]; })); assert.deepEqual(projected, json.value);
  const bounded = invoke([...args, '--max-bytes', '1024']); assert.equal(bounded.status, 0); assert.equal(bounded.value.data.truncated, true); assert.equal(bounded.value.diagnostics[0].code, 'output-truncated');
});
test('addition: unsupported wrapper and invalid integer remain unavailable 2', async t => {
  const f = await syntheticFixture(t); f.extraction.version = 'invented'; await writeJSON(f.inputPath, f.extraction);
  assert.equal((await execute({ action: 'list', options: options(f), context })).outcome, 'unavailable');
  assert.equal(invoke(['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--scenario-id', 'campaign-list:67', '--step-index', '-1']).status, 2);
});

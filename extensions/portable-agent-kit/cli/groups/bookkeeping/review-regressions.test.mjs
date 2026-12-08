import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { constants } from 'node:fs';
import { publishPair } from './publication.mjs';
import { execute } from './index.mjs';
import { bookkeepingFixture, trustedTestAdapters } from './test-support.mjs';
import { writeJSON } from '../occurrence/test-support.mjs';
import { readJSON, canonicalJSON, sha256 } from '../../common/core.mjs';
import { createAdapters, emptyAdapters } from '../../common/adapters.mjs';
import { runCLI } from '../../common/cli.mjs';
import { validateDomainSchema, SCHEMA_ERRORS } from '../occurrence/documents.mjs';

// All native filesystem operations and fault injection are confined to test-owned
// OS roots. The in-process providers below are test-only, never approval evidence.
async function pair(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const member of ['input', 'catalog', 'journals']) await fs.mkdir(path.join(root, member));
  const files = [];
  for (const member of ['input/extraction.json', 'catalog/catalog.json']) {
    const p = path.join(root, member); const before = Buffer.from('{"status":null}\n');
    await fs.writeFile(p, before, { mode: 0o600 });
    files.push({ path: p, preimageHash: sha256(before), bytes: Buffer.from('{"status":null,"receipt":"synthetic"}\n'), mode: 0o600 });
  }
  return { root, files, journalPath: path.join(root, 'journals/journal.json'), operationId: 'synthetic-recovery-operation', proposalHash: sha256('synthetic-proposal'), preservationHash: sha256('synthetic-preservation') };
}
async function interruptedPair(f, index) {
  const io = { ...fs, rename: async (from, to) => {
    await fs.rename(from, to);
    if (to === f.files[index].path) throw Error('synthetic crash immediately after native document rename');
  } };
  await assert.rejects(publishPair({ ...f, io, assertHeld: async () => {} }), { code: 'recovery-required' });
  return (await readJSON(f.journalPath)).value;
}
for (const index of [0, 1]) test(`review-1 / crash-before-and-between-renames: post-rename pre-fsync fault at document ${index}, separate parents`, async t => {
  const f = await pair(t); const journal = await interruptedPair(f, index);
  assert.equal(journal.state, 'pending'); assert.equal(journal.files[index].published, false);
  assert.equal(sha256(await fs.readFile(f.files[index].path)), sha256(f.files[index].bytes));
  const observed = [];
  const io = { ...fs, open: async (p, flags, mode) => {
    const handle = await fs.open(p, flags, mode); const sync = handle.sync.bind(handle);
    handle.sync = async () => { await sync(); observed.push({ path: p, directory: Boolean(flags & constants.O_DIRECTORY) }); };
    return handle;
  }, rename: async (from, to) => {
    if (to === f.journalPath) for (const file of f.files.slice(0, index + 1)) {
      assert.equal(observed.some(v => !v.directory && v.path === file.path), true, 'recovered document descriptor was fsynced before journal replacement');
      assert.equal(observed.some(v => v.directory && v.path === path.dirname(file.path)), true, 'its separate parent was fsynced before journal replacement');
    }
    await fs.rename(from, to);
  } };
  let recoveryAuthorityChecks = 0;
  const result = await publishPair({ ...f, recovery: journal, io, assertHeld: async () => { recoveryAuthorityChecks++; } });
  assert.equal(result.journal.state, 'completed'); assert.ok(recoveryAuthorityChecks > 0);
  for (const file of f.files) assert.equal(sha256(await fs.readFile(file.path)), sha256(file.bytes));
  assert.deepEqual((await readJSON(f.journalPath)).value, result.journal);
});
for (const deniedAt of ['file-sync', 'parent-sync', 'authority']) test(`review-1 / authorized-recovery-readback: ${deniedAt} failure cannot certify an already visible candidate`, async t => {
  const f = await pair(t); const journal = await interruptedPair(f, 0); const journalBefore = await fs.readFile(f.journalPath);
  let synced = false;
  const io = { ...fs, open: async (p, flags, mode) => {
    const handle = await fs.open(p, flags, mode); const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if ((deniedAt === 'file-sync' && p === f.files[0].path) || (deniedAt === 'parent-sync' && p === path.dirname(f.files[0].path))) throw Error('synthetic unsupported fsync');
      await sync(); if (p === f.files[0].path) synced = true;
    };
    return handle;
  } };
  await assert.rejects(publishPair({ ...f, recovery: journal, io, assertHeld: async () => { if (deniedAt === 'authority' && synced) throw Error('synthetic lost recovery authority'); } }), { code: 'recovery-required' });
  assert.deepEqual(await fs.readFile(f.journalPath), journalBefore);
  assert.equal(sha256(await fs.readFile(f.files[1].path)), f.files[1].preimageHash);
});
async function propose(f) {
  const r = await execute({ action: 'propose', options: { input: f.inputPath, catalog: f.catalogPath, proposal: f.intentPath }, context: { apiVersion: '1.0.0', adapters: emptyAdapters } });
  assert.equal(r.outcome, 'success', JSON.stringify(r)); await writeJSON(f.proposalPath, r.data.proposal); return r.data.proposal;
}
for (const variant of ['enum-to-type', 'required-constraint']) test(`review-4 / pointer-and-baseline-preservation: ${variant} at the same instance pointer is a new failure, including cache hits`, async t => {
  const f = await bookkeepingFixture(t);
  const stateSchema = variant === 'enum-to-type' ? { type: 'string', enum: ['approved'] } : { type: 'object', required: ['first', 'second'], properties: { first: { type: 'integer' }, second: { type: 'integer' } } };
  const before = variant === 'enum-to-type' ? 'legacy' : { first: 1 }; const value = variant === 'enum-to-type' ? 42 : { second: 1 };
  f.record.implementationWork.state = before; await writeJSON(f.inputPath, f.extraction);
  f.intent.deltas[0] = { document: 'input', pointer: '/occurrences/0/implementationWork/state', operation: 'replace', before, value }; await writeJSON(f.intentPath, f.intent);
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { occurrences: { type: 'array', items: { type: 'object', properties: { implementationWork: { type: 'object', properties: { state: stateSchema } } } } } } };
  const schemaPath = path.join(f.root, 'synthetic-extraction.schema.json'); await writeJSON(schemaPath, schema); const schemaHash = sha256(await fs.readFile(schemaPath));
  const p = await propose(f); const base = await trustedTestAdapters(f.root); const original = base.require('documents'); const contract = await original.readSchemas({});
  contract.allowedDeltas.push({ document: 'input', pointer: f.intent.deltas[0].pointer, operation: 'replace' });
  const adapters = createAdapters({ authorization: base.require('authorization'), durability: base.require('durability'), documents: { ...original, readSchemas: async () => structuredClone(contract), validateDelta: async ({ preimages, candidates, baselineFindings }) => ({ valid: true, findings: [], baselineFindings, inputHashes: preimages.map(v => v.sha256), candidateHashes: candidates.map(v => v.sha256), contractIdentity: contract.contractIdentity }) } });
  const a = await validateDomainSchema(JSON.parse(p.files[0].preimage.text), schemaPath, schemaHash); const b = await validateDomainSchema(JSON.parse(p.files[0].candidate.text), schemaPath, schemaHash);
  assert.equal(a.diagnostics[0].pointer, f.intent.deltas[0].pointer); assert.equal(b.diagnostics[0].pointer, f.intent.deltas[0].pointer);
  if (variant === 'enum-to-type') assert.equal(b.diagnostics.some(v => v.keyword === 'type'), true);
  else { assert.equal(a.diagnostics[0].schemaPointer, b.diagnostics[0].schemaPointer); assert.notDeepEqual(a[SCHEMA_ERRORS][0].params, b[SCHEMA_ERRORS][0].params); }
  const cache = path.join(f.root, 'cache'); await fs.mkdir(cache);
  const options = { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath, 'cache-root': cache, 'allow-write': true, approval: 'synthetic-approval' };
  for (const attempt of [0, 1]) {
    const r = await execute({ action: 'validate', options, context: { apiVersion: '1.0.0', adapters } });
    assert.equal(r.outcome, 'mismatch', JSON.stringify(r)); assert.equal(r.diagnostics.filter(v => v.code === 'schema-mismatch' && v.pointer === f.intent.deltas[0].pointer).length, 1);
    assert.equal(JSON.stringify(r).includes('constraint'), false, 'private constraint details never enter external DTO');
    assert.equal((await fs.readdir(cache)).length, 4, `complete immutable cache unchanged on attempt ${attempt}`);
  }
  const applied = await execute({ action: 'apply', options, context: { apiVersion: '1.0.0', adapters } }); assert.equal(applied.outcome, 'denied'); assert.equal(await fs.stat(path.join(f.root, 'journal.json')).then(() => true, () => false), false);
});
test('review-7 / cache-poison-and-live-guard: oversized bookkeeping schema-cache records remain misses, not failed validation', async t => {
  const f = await bookkeepingFixture(t); await propose(f); const adapters = await trustedTestAdapters(f.root); const cache = path.join(f.root, 'cache'); await fs.mkdir(cache);
  const options = { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath, 'cache-root': cache, 'allow-write': true, approval: 'synthetic-approval', 'max-input-bytes': 65536 };
  assert.equal((await execute({ action: 'validate', options, context: { apiVersion: '1.0.0', adapters } })).outcome, 'success');
  const members = await fs.readdir(cache); assert.equal(members.length, 4); const oversized = Buffer.alloc(131072, 32);
  for (const member of members) await fs.writeFile(path.join(cache, member), oversized);
  const r = await execute({ action: 'validate', options, context: { apiVersion: '1.0.0', adapters } }); assert.equal(r.outcome, 'success', JSON.stringify(r));
  assert.equal(r.data.cache.length, 4); assert.equal(r.data.cache.every(c => c.diagnostic === 'cache-miss-input-bound' && c.persisted === false), true); assert.equal(r.diagnostics.filter(c => c.code === 'cache-miss-input-bound').length, 4);
  assert.deepEqual(await fs.readdir(cache), members); for (const member of members) assert.deepEqual(await fs.readFile(path.join(cache, member)), oversized);
});
test('review-2 / bookkeeping-apply-negative: failed publication keeps its primary diagnostic when release also fails', async t => {
  const f = await bookkeepingFixture(t); await propose(f); const base = await trustedTestAdapters(f.root, { stopAt: 1 }); let releases = 0;
  const original = base.require('authorization'); const adapters = createAdapters({ documents: base.require('documents'), durability: base.require('durability'), authorization: { ...original, release: async args => { releases++; await original.release(args); throw Error('synthetic-private-release-error'); } } });
  let output = '';
  const code = await runCLI(['bookkeeping', 'apply', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.proposalPath, '--allow-write', '--approval', 'synthetic-approval'], { adapters, output: value => { output += value; } });
  const r = JSON.parse(output); assert.equal(code, 2); assert.equal(releases, 1); assert.deepEqual(r.diagnostics.map(v => v.code), ['recovery-required', 'coordination-release-failed']); assert.equal(output.includes('synthetic-private-release-error'), false);
  const journal = (await readJSON(path.join(f.root, 'journal.json'))).value; assert.equal(journal.state, 'pending'); assert.equal(journal.files[0].published, true); assert.equal(journal.files[1].published, false);
});
test('review-2 / idempotency-and-supplemental-history: no-op receipt survives failed release without duplicate publication', async t => {
  const f = await bookkeepingFixture(t); await propose(f); const base = await trustedTestAdapters(f.root); const options = { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath, 'allow-write': true, approval: 'synthetic-approval' };
  assert.equal((await execute({ action: 'apply', options, context: { apiVersion: '1.0.0', adapters: base } })).outcome, 'success');
  const before = await fs.readFile(path.join(f.root, 'journal.json')); const original = base.require('authorization'); let releases = 0;
  const adapters = createAdapters({ documents: base.require('documents'), durability: base.require('durability'), authorization: { ...original, release: async args => { releases++; await original.release(args); throw Error('synthetic cleanup error'); } } });
  const r = await execute({ action: 'apply', options, context: { apiVersion: '1.0.0', adapters } }); assert.equal(r.outcome, 'denied'); assert.equal(r.data.noOp, true); assert.equal(r.data.receipt.journal.state, 'completed'); assert.equal(releases, 1); assert.deepEqual(await fs.readFile(path.join(f.root, 'journal.json')), before);
});
test('review-2 / stdout-readonly-default: guarded proposal persistence facts survive failed release', async t => {
  const f = await bookkeepingFixture(t); const out = path.join(f.root, 'out'); await fs.mkdir(out); const base = await trustedTestAdapters(f.root); const original = base.require('authorization'); let releases = 0;
  const adapters = createAdapters({ documents: base.require('documents'), durability: base.require('durability'), authorization: { ...original, release: async args => { releases++; await original.release(args); throw Error('synthetic cleanup error'); } } });
  const r = await execute({ action: 'propose', options: { input: f.inputPath, catalog: f.catalogPath, proposal: f.intentPath, 'output-root': out, 'allow-write': true, approval: 'synthetic-approval' }, context: { apiVersion: '1.0.0', adapters } });
  assert.equal(r.outcome, 'denied'); assert.equal(releases, 1); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); const written = await fs.readFile(path.join(out, 'proposal.json'));
  assert.equal(r.data.persistence.sha256, sha256(written)); assert.equal(r.data.persistence.length, written.length);
});
for (const format of ['json', 'text', 'bounded']) test(`review-2 / bookkeeping-apply-success: completed publication facts survive one failed release (${format})`, async t => {
  const f = await bookkeepingFixture(t); const p = await propose(f); const base = await trustedTestAdapters(f.root); let releases = 0;
  const original = base.require('authorization'); const adapters = createAdapters({ documents: base.require('documents'), durability: base.require('durability'), authorization: { ...original, release: async args => { releases++; await original.release(args); throw Error('synthetic-private-cleanup-content'); } } });
  let output = '';
  const args = ['bookkeeping', 'apply', '--input', f.inputPath, '--catalog', f.catalogPath, '--proposal', f.proposalPath, '--allow-write', '--approval', 'synthetic-approval', ...(format === 'text' ? ['--format', 'text'] : format === 'bounded' ? ['--max-bytes', '1024'] : [])];
  const code = await runCLI(args, { adapters, output: value => { output += value; } }); assert.equal(code, 2); assert.equal(releases, 1); assert.equal(output.includes('synthetic-private-cleanup-content'), false);
  const r = format === 'text' ? Object.fromEntries(output.trim().split('\n').map(line => { const i = line.indexOf(': '); return [line.slice(0, i), JSON.parse(line.slice(i + 2))]; })) : JSON.parse(output);
  assert.equal(r.outcome, 'denied');
  if (format === 'bounded') { assert.equal(r.data.truncated, true); assert.equal(r.diagnostics[0].code, 'output-truncated'); }
  else { assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.equal(r.data.publication, 'completed-per-file-durable-readback'); assert.equal(r.data.receipt.journal.state, 'completed'); assert.equal(r.data.noOp, false); }
  const journal = (await readJSON(path.join(f.root, 'journal.json'))).value; assert.equal(journal.state, 'completed');
  for (const file of p.files) assert.equal(sha256(await fs.readFile(file.path)), file.candidate.sha256);
  assert.equal(JSON.parse(await fs.readFile(f.inputPath, 'utf8')).occurrences[0].implementationWork.history.length, 2, 'publication not retried');
});

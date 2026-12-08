import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createAdapters } from '../../common/adapters.mjs';
import { execute } from './index.mjs';
import { syntheticFixture, writeJSON } from './test-support.mjs';
import { sha256 } from '../../common/core.mjs';

test('cache-hit-and-input-invalidation / cache-poison-and-live-guard: immutable cache never substitutes pinned source proof', async t => {
  const f = await syntheticFixture(t); const cache = path.join(f.root, 'cache'); await fs.mkdir(cache);
  let approvals = 0;
  const adapters = createAdapters({ authorization: { version: '1.0.0', identity: 'test-only-cache-authority', authenticate: async ({ request }) => { assert.equal(request.purpose, 'cache'); approvals++; return {}; }, acquire: async () => ({}), assertHeld: async () => true, release: async () => {} } });
  const options = { input: f.inputPath, catalog: f.catalogPath, 'source-root': f.repo, 'cache-root': cache, 'allow-write': true, approval: 'synthetic-cache' }; const context = { apiVersion: '1.0.0', adapters };
  assert.equal((await execute({ action: 'list', options, context })).outcome, 'success'); assert.equal(approvals, 1);
  assert.equal((await execute({ action: 'list', options, context })).outcome, 'success'); assert.equal(approvals, 1);
  const entries = await fs.readdir(cache); assert.equal(entries.length, 1); const p = path.join(cache, entries[0]); const record = JSON.parse(await fs.readFile(p, 'utf8')); record.findings.valid = false; await writeJSON(p, record);
  const corrupted = await execute({ action: 'list', options, context }); assert.equal(corrupted.outcome, 'success'); assert.equal(corrupted.diagnostics.some(d => d.code === 'cache-miss-integrity-or-key'), true); assert.equal(approvals, 1);
  f.step.verification.result = 'blocked'; await writeJSON(f.catalogPath, f.catalog); f.extraction.metadata.catalogSnapshots = [{ file: 'catalog.json', sha256: sha256(await fs.readFile(f.catalogPath)), role: 'implementation_bookkeeping' }]; await writeJSON(f.inputPath, f.extraction);
  assert.equal((await execute({ action: 'list', options, context })).outcome, 'success'); assert.equal(approvals, 2); assert.equal((await fs.readdir(cache)).length, 2);
  f.extraction.sourceFiles.find(v => v.path === 'source/adapter.mjs').sha256 = '0'.repeat(64); await writeJSON(f.inputPath, f.extraction);
  const stale = await execute({ action: 'list', options, context }); assert.equal(stale.outcome, 'mismatch'); assert.equal(stale.diagnostics[0].code, 'source-hash-mismatch'); assert.equal(approvals, 2);
});

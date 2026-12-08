import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyDeltas, at, preservedNulls } from './delta.mjs';
import { validateSchema } from '../../common/validation.mjs';
import { bookkeepingFixture } from './test-support.mjs';
import { readPair, createProposal } from './contracts.mjs';
import { execute as occurrence } from '../occurrence/index.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';

test('addition: minimal source-span edits preserve unrelated bytes, escaped pointers and deterministic candidates', () => {
  const source = '{ "a/b": {"~": [null]}, "untouched" : 1.000 }\n'; const delta = { document: 'input', pointer: '/a~1b/~0', operation: 'append', before: [null], value: { z: 2, a: 1 } };
  const next = applyDeltas(source, [delta]); assert.equal(at(JSON.parse(next), '/a~1b/~0')[0], null); assert.match(next, /"untouched" : 1\.000/); assert.deepEqual(preservedNulls(JSON.parse(source), JSON.parse(next)), []);
  assert.equal(next, applyDeltas(source, [{ ...delta, value: { a: 1, z: 2 } }]));
});
test('addition: overlapping pointers, duplicate JSON keys and unsafe members are rejected', () => {
  const d = { document: 'input', pointer: '/a', operation: 'replace', before: 1, value: 2 };
  assert.throws(() => applyDeltas('{"a":1,"a":1}', [d]), { code: 'invalid-json' });
  assert.throws(() => applyDeltas('{"a":1}', [d, d]), { code: 'input-shape' });
  assert.throws(() => at({}, '/__proto__'), { code: 'input-shape' });
});
test('addition: group-owned wrapper/result JSON schemas validate real action facts, not domain authority', async t => {
  const f = await bookkeepingFixture(t); const proposal = await createProposal(f.intent, await readPair({ input: f.inputPath, catalog: f.catalogPath }));
  const schema = fileURLToPath(new URL('./bookkeeping.schema.json', import.meta.url)); assert.equal((await validateSchema(f.intent, schema)).valid, true); assert.equal((await validateSchema(proposal, schema)).valid, true);
  const r = await occurrence({ action: 'list', options: { input: f.inputPath, catalog: f.catalogPath, 'source-root': f.repo }, context: { apiVersion: '1.0.0', adapters: emptyAdapters } }); assert.equal(r.outcome, 'success'); assert.equal((await validateSchema(r, path.resolve(fileURLToPath(new URL('../occurrence/result.schema.json', import.meta.url))))).valid, true);
});

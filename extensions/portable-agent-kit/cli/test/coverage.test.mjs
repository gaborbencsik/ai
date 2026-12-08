import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildCoverage, coveragePlanPath } from './build-coverage.mjs';
import { canonicalJSON, sha256 } from '../common/core.mjs';
import { validateSchema } from '../common/validation.mjs';
import { CATALOG_SCHEMA, CATALOG_SCHEMA_HASH, validateDomainSchema } from '../groups/occurrence/documents.mjs';
const matrixURL = new URL('./plan-coverage.json',import.meta.url);
const schemaPath = fileURLToPath(new URL('../schemas/plan-coverage.schema.json',import.meta.url));

test('integration: all 84 plan IDs are pinned, deterministic and honestly classified, never auto-PASS', async () => {
  const matrix = JSON.parse(await fs.readFile(matrixURL,'utf8'));
  const expected = await buildCoverage();
  assert.equal(canonicalJSON(matrix),canonicalJSON(expected));
  assert.equal((await validateSchema(matrix,schemaPath)).valid,true);
  assert.deepEqual(matrix.counts,{full:17,partial:63,gated:4,total:84});
  const bytes = await fs.readFile(coveragePlanPath());
  const plan = JSON.parse(bytes);
  assert.equal(matrix.planSha256,sha256(bytes));
  assert.equal(new Set(matrix.entries.map(e=>e.id)).size,84);
  matrix.entries.forEach((entry,i)=>{
    assert.equal(entry.id,plan['test-cases'][i].id); assert.equal(entry.sequence,i+1);
    assert.equal(entry.expectedExit,plan['test-cases'][i]['expected-output']['exit-code']);
    assert.equal(entry.fixtureKind,plan['test-cases'][i]['initial-state']['fixture-kind']);
    assert.equal(entry.acceptance,null); assert.equal(plan['test-cases'][i].status,null);
    assert.equal(Object.hasOwn(entry,'passed'),false);
    if(entry.coverage==='full') assert.deepEqual(entry.gaps,[]); else assert.ok(entry.gaps.length>0);
  });
  for(const entry of plan.scope) assert.equal(entry.status,null);
  for (const id of ['runtime-check-success','metrics-extract-success','metrics-extract-negative','parallel-and-codemode-accounting','bookkeeping-apply-success','authorized-recovery-readback']) {
    const entry = matrix.entries.find(e => e.id === id); assert.equal(entry.coverage,'partial'); assert.equal(entry.acceptance,null);
  }
  assert.ok(matrix.entries.find(e => e.id === 'optional-sharedindex-and-dirty-preservation').evidence.some(e => e.path.endsWith('/ignored-preservation.test.mjs')));
  assert.ok(matrix.entries.find(e => e.id === 'delivery-commit-success').evidence.some(e => e.selector === 'actual delivery and bookkeeping release failures'));
  assert.ok(matrix.entries.find(e => e.id === 'metrics-extract-success').evidence.some(e => e.selector === 'bounded actual saved-Pi source inspection'));
  assert.ok(matrix.entries.find(e => e.id === 'pointer-and-baseline-preservation').basis.includes('Review #4'));
  assert.ok(matrix.entries.find(e => e.id === 'cache-poison-and-live-guard').basis.includes('Review #7'));
  assert.ok(matrix.entries.find(e => e.id === 'all-mutation-guards').basis.includes('Second-review residual #1'));
  assert.ok(matrix.entries.find(e => e.id === 'cache-poison-and-live-guard').basis.includes('Second-review residual #2'));
  assert.ok(matrix.entries.find(e => e.id === 'cache-poison-and-live-guard').basis.includes('Second-review residual #3'));
  assert.ok(matrix.entries.find(e => e.id === 'all-mutation-guards').evidence.some(e => e.path.endsWith('/evidence/cleanup-provenance.test.mjs')));
  assert.ok(matrix.entries.find(e => e.id === 'cache-poison-and-live-guard').evidence.some(e => e.path.endsWith('/occurrence/cleanup-provenance.test.mjs')));
  assert.ok(matrix.entries.find(e => e.id === 'cache-poison-and-live-guard').evidence.some(e => e.path.endsWith('/workspace/test/extreme-cache.test.mjs')));
  assert.equal(await fs.readFile(matrixURL,'utf8'),JSON.stringify(expected,null,2)+'\n');
});

test('integration: coverage schema refuses acceptance promotion, missing IDs and full-with-gaps',async()=>{
  const matrix=await buildCoverage();
  for(const mutate of [m=>{m.entries[0].acceptance=true;},m=>{m.entries.pop();},m=>{m.entries.find(e=>e.coverage==='partial').coverage='full';}]){
    const changed=structuredClone(matrix);mutate(changed);assert.equal((await validateSchema(changed,schemaPath)).valid,false);
  }
});

test('integration: every common and group tooling schema compiles with installed strict local-only validator',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));const paths=[];
  async function walk(directory){for(const entry of await fs.readdir(directory,{withFileTypes:true})){const p=directory+'/'+entry.name;if(entry.isDirectory())await walk(p);else if(entry.name==='schema.json'||entry.name.endsWith('.schema.json'))paths.push(p);}}
  await walk(root+'schemas');await walk(root+'groups');
  assert.ok(paths.length>=12);
  for(const schema of paths) {
    const check = schema === CATALOG_SCHEMA ? await validateDomainSchema({}, schema, CATALOG_SCHEMA_HASH) : await validateSchema({}, schema);
    assert.equal(typeof check.valid,'boolean',schema);
  }
});

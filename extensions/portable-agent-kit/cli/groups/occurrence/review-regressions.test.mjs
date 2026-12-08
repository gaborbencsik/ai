import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { syntheticFixture, runGit, writeJSON } from './test-support.mjs';
import { validateCached } from './cache.mjs';
import { readJSON, sha256 } from '../../common/core.mjs';
import { createAdapters } from '../../common/adapters.mjs';
const cli = fileURLToPath(new URL('../../agent-kit', import.meta.url));
const resolveArgs = f => ['occurrence', 'resolve', '--input', f.inputPath, '--catalog', f.catalogPath, '--source-root', f.repo, '--scenario-id', 'campaign-list:67', '--step-index', '1'];
function child(f, environment = {}) {
  const r = spawnSync(process.execPath, [cli, ...resolveArgs(f)], { encoding: 'utf8', env: { ...process.env, ...environment } }); assert.equal(r.error, undefined); return { code: r.status, value: JSON.parse(r.stdout) };
}
test('review-3 / occurrence-resolve-success: inherited Git redirects/config and replacement objects cannot replace explicit pinned blobs', async t => {
  const f = await syntheticFixture(t); const decoy = path.join(f.root, 'decoy'); await fs.mkdir(decoy); runGit(decoy, ['init', '-q']);
  const original = runGit(f.repo, ['rev-parse', `${f.commit}:source/widget.feature`]);
  const wrong = path.join(f.root, 'wrong-feature'); await fs.writeFile(wrong, 'When I activate "Wrong source"\n'); const replacement = runGit(f.repo, ['hash-object', '-w', wrong]);
  runGit(f.repo, ['replace', original, replacement]);
  const globalConfig = path.join(f.root, 'hostile-gitconfig'); await fs.writeFile(globalConfig, `[core]\n repositoryformatversion = invalid\n`);
  const r = child(f, { GIT_DIR: path.join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_COMMON_DIR: path.join(decoy, '.git'), GIT_OBJECT_DIRECTORY: path.join(decoy, '.git/objects'), GIT_INDEX_FILE: path.join(f.root, 'unrelated-index'), GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.repositoryformatversion', GIT_CONFIG_VALUE_0: 'invalid', GIT_NO_REPLACE_OBJECTS: '0', GIT_NO_LAZY_FETCH: '0' });
  assert.equal(r.code, 0, JSON.stringify(r.value)); assert.equal(r.value.data.sourceText, 'When I activate "Duplicate"');
  assert.equal(r.value.provenance.some(v => v.path === 'source/widget.feature' && v.blob === original), true);
  assert.equal(await fs.stat(path.join(f.root, 'unrelated-index')).then(() => true, () => false), false);
});
async function objectInventory(root) {
  const records = [];
  const walk = async (p, member = '') => {
    for (const name of (await fs.readdir(p)).sort()) {
      const target = path.join(p, name); const relative = member ? `${member}/${name}` : name; const stat = await fs.lstat(target);
      if (stat.isDirectory()) await walk(target, relative);
      else { assert.equal(stat.isFile(), true); records.push({ path: relative, sha256: sha256(await fs.readFile(target)), mode: stat.mode, size: stat.size }); }
    }
  };
  await walk(root); return records;
}
test('review-3 / occurrence-resolve-negative: missing promisor blob does not lazily fetch or write objects, offline local source only', async t => {
  const f = await syntheticFixture(t); const remote = path.join(f.root, 'offline-source'); await fs.cp(f.repo, remote, { recursive: true });
  runGit(f.repo, ['config', 'core.repositoryformatversion', '1']); runGit(f.repo, ['config', 'extensions.partialclone', 'origin']);
  runGit(f.repo, ['config', 'remote.origin.url', remote]); runGit(f.repo, ['config', 'remote.origin.promisor', 'true']); runGit(f.repo, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
  const missing = runGit(f.repo, ['rev-parse', `${f.commit}:source/widget.feature`]); const objectRoot = path.join(f.repo, '.git/objects');
  await fs.unlink(path.join(objectRoot, missing.slice(0, 2), missing.slice(2)));
  const before = await objectInventory(objectRoot);
  const r = child(f, { GIT_NO_LAZY_FETCH: '0', GIT_NO_REPLACE_OBJECTS: '0' }); assert.equal(r.code, 2); assert.equal(r.value.diagnostics[0].code, 'unavailable-source');
  assert.deepEqual(await objectInventory(objectRoot), before); assert.equal(await fs.stat(path.join(f.repo, '.git/FETCH_HEAD')).then(() => true, () => false), false);
  // The fixture remote is an explicit local OS member; even a regressed runner
  // can only fetch from this disposable source, never a network endpoint.
});
test('review-7 / cache-poison-and-live-guard: oversized regular record is an explicit retained miss, unsafe aliases still deny', async t => {
  const f = await syntheticFixture(t); const cache = path.join(f.root, 'cache'); await fs.mkdir(cache); const schemaPath = path.join(f.root, 'small.schema.json');
  await writeJSON(schemaPath, { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', required: ['count'], properties: { count: { type: 'integer' } } }); const schema = await readJSON(schemaPath);
  let publications = 0;
  const adapters = createAdapters({ authorization: { version: '1.0.0', identity: 'test-only-cache-authority', authenticate: async () => { publications++; return {}; }, acquire: async () => ({}), assertHeld: async () => true, release: async () => {} } });
  const options = { 'cache-root': cache, 'allow-write': true, approval: 'synthetic', 'max-input-bytes': 1024 };
  const validate = () => validateCached({ count: 1 }, schemaPath, schema.sha256, { options, adapters, inputHash: sha256('{"count":1}'), protectedPaths: [schemaPath] });
  assert.equal((await validate()).valid, true); const members = await fs.readdir(cache); assert.equal(members.length, 1); const target = path.join(cache, members[0]);
  const oversized = Buffer.alloc(2048, 32); await fs.writeFile(target, oversized); const before = await fs.stat(target);
  const r = await validate(); assert.equal(r.valid, true); assert.deepEqual(r.cache, { hit: false, diagnostic: 'cache-miss-input-bound', persisted: false }); assert.equal(publications, 1);
  assert.deepEqual(await fs.readFile(target), oversized); const after = await fs.stat(target); assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.mode, before.mode);
  await fs.unlink(target); await fs.symlink(schemaPath, target); await assert.rejects(validate(), { code: 'unsafe-path' });
  await fs.unlink(target); await fs.link(schemaPath, target); await assert.rejects(validate(), { code: 'unsafe-path' }); assert.equal(publications, 1);
});

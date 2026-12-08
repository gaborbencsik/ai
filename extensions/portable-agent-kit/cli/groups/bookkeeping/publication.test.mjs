import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { publishPair, publicationPaths } from './publication.mjs';
import { sha256, readJSON } from '../../common/core.mjs';

// Synthetic mechanism fixtures only. These callbacks simulate already held
// authorization; they are not production providers or external trust roots.
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-docs-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = [];
  for (const name of ['extraction.json', 'catalog.json']) {
    const p = path.join(root, name); const old = Buffer.from('{"status":null}\n');
    await fs.writeFile(p, old, { mode: 0o600 });
    files.push({ path: p, preimageHash: sha256(old), bytes: Buffer.from('{"status":null,"receipt":"synthetic"}\n'), mode: 0o600 });
  }
  return { root, files, journalPath: path.join(root, 'journal.json'), operationId: 'synthetic-operation', proposalHash: sha256('synthetic-proposal'), preservationHash: sha256('synthetic-preserved') };
}
test('addition: durable exact pair publication and completed readbacks', async t => {
  const f = await fixture(t); const result = await publishPair({ ...f, assertHeld: async () => {} });
  assert.equal(result.journal.state, 'completed');
  for (let i = 0; i < 2; i++) assert.deepEqual(await fs.readFile(f.files[i].path), f.files[i].bytes);
  assert.deepEqual((await readJSON(f.journalPath)).value, result.journal);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ['catalog.json', 'extraction.json', 'journal.json']);
});
for (const published of [0, 1, 2]) test(`crash-before-and-between-renames: synthetic stop with ${published} candidates`, async t => {
  const f = await fixture(t); let stopped = false;
  const assertHeld = async () => {
    if (stopped) throw Error('synthetic lost coordination');
    let journal; try { journal = (await readJSON(f.journalPath)).value; } catch { return; }
    const count = journal.files.filter(v => v.published).length;
    if (count === published && journal.state === 'pending') { stopped = true; throw Error('synthetic crash'); }
  };
  await assert.rejects(publishPair({ ...f, assertHeld }), { code: 'recovery-required' });
  const journal = (await readJSON(f.journalPath)).value;
  assert.equal(journal.state, 'pending');
  assert.equal(journal.files.filter(v => v.published).length, published);
  for (let i = 0; i < 2; i++) assert.equal(sha256(await fs.readFile(f.files[i].path)), i < published ? sha256(f.files[i].bytes) : f.files[i].preimageHash);
  const recovered = await publishPair({ ...f, recovery: journal, assertHeld: async () => {} });
  assert.equal(recovered.journal.state, 'completed');
});
test('recovery-contradictory-journal: third hash is refused unchanged', async t => {
  const f = await fixture(t); const complete = await publishPair({ ...f, assertHeld: async () => {} });
  await fs.writeFile(f.files[0].path, 'synthetic contradictory content');
  const before = await Promise.all(f.files.map(v => fs.readFile(v.path)));
  await assert.rejects(publishPair({ ...f, recovery: complete.journal, assertHeld: async () => {} }), { code: 'recovery-required' });
  for (let i = 0; i < 2; i++) assert.deepEqual(await fs.readFile(f.files[i].path), before[i]);
});
test('addition: changed document or staged bytes at replacement guard are never overwritten/published', async t => {
  for (const changed of ['document', 'candidate']) {
    const f = await fixture(t); let observed = 0; const storage = publicationPaths(f);
    const assertHeld = async () => {
      let journal; try { journal = (await readJSON(f.journalPath)).value; } catch { return; }
      if (!journal.files.some(v => v.published) && ++observed === 2) await fs.writeFile(changed === 'document' ? f.files[0].path : storage.stages[0], 'synthetic competing writer');
    };
    await assert.rejects(publishPair({ ...f, assertHeld }), { code: 'recovery-required' });
    assert.equal(await fs.readFile(f.files[0].path, 'utf8'), changed === 'document' ? 'synthetic competing writer' : '{"status":null}\n');
    assert.equal((await readJSON(f.journalPath)).value.state, 'pending');
  }
});
test('addition: explicit recovery handles an interrupted but bound journal candidate', async t => {
  const f = await fixture(t); let stopped = false;
  await assert.rejects(publishPair({ ...f, assertHeld: async () => { if (stopped) throw Error('synthetic stop'); try { await fs.lstat(f.journalPath); stopped = true; throw Error('synthetic stop'); } catch (e) { if (e.code !== 'ENOENT') throw e; } } }), { code: 'recovery-required' });
  const journal = (await readJSON(f.journalPath)).value; const storage = publicationPaths(f);
  await assert.rejects(publishPair({ ...f, recovery: journal, assertHeld: async () => { try { await fs.lstat(storage.journalStage); throw Error('synthetic interrupted journal rename'); } catch (e) { if (e.code !== 'ENOENT') throw e; } } }), { code: 'recovery-required' });
  assert.equal((await readJSON(f.journalPath)).value.state, 'pending');
  assert.equal((await publishPair({ ...f, recovery: journal, assertHeld: async () => {} })).journal.state, 'completed');
});
test('addition: existing journal and changed fresh mode refuse normal publication', async t => {
  const f = await fixture(t);
  await fs.chmod(f.files[0].path, 0o644);
  await assert.rejects(publishPair({ ...f, assertHeld: async () => {} }), { code: 'mutation-denied' });
  await fs.chmod(f.files[0].path, 0o600);
  await fs.writeFile(f.journalPath, 'existing operation');
  await assert.rejects(publishPair({ ...f, assertHeld: async () => {} }), { code: 'mutation-denied' });
  assert.equal(await fs.readFile(f.journalPath, 'utf8'), 'existing operation');
});

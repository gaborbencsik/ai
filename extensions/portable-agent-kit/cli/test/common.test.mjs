import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KitError, sha256, canonicalJSON, memberPath, canonicalPath, assertWritePath, confinedPath, readSnapshot, readJSON, hashFile, envelope, render, exitFor, redact, exactKeys, positiveInteger } from '../common/core.mjs';
import { COMMANDS, parseInvocation, opencliDescription } from '../common/commands.mjs';
import { runCLI } from '../common/cli.mjs';
import { createAdapters, emptyAdapters, validateWriteRequest, withMutation, restrictionBoundary } from '../common/adapters.mjs';
import { validateOpenCLI, OPENCLI_SHA256, verifySchemaCopy, validateSchema, immutableKey, cacheRecord, inspectCache } from '../common/validation.mjs';
import { createManifest, validateManifest, unprovenAxes, validateRefMetadata, resolveProof, validateCommitRequest, validateJournal, classifyRecovery, preservationDigest } from '../common/manifests.mjs';

const executable = fileURLToPath(new URL('../agent-kit', import.meta.url));
async function fixture(t) { const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'kit-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
async function invoke(args, settings = {}) { const chunks = []; const code = await runCLI(args, { output: s => chunks.push(s), ...settings }); return { code, text: chunks.join(''), value: JSON.parse(chunks.join('')) }; }
const argsFor = (g, a) => [g, a, ...COMMANDS[g][a].required.flatMap(k => [`--${k}`, k === 'step-index' ? '0' : 'fixture'])];
function authority(log = [], { authenticate = true, held = true } = {}) {
  return createAdapters({ authorization: { version: '1.0.0', identity: 'synthetic:test-only',
    async authenticate() { log.push('authenticate'); return authenticate ? { synthetic: true } : null; },
    async acquire() { log.push('acquire'); return { synthetic: true }; }, async assertHeld() { log.push('assertHeld'); return held; }, async release() { log.push('release'); }
  } });
}
const requestFor = root => ({ version: '1.0.0', operationId: 'fixture-op', operation: 'evidence.pack', paths: [path.join(root, 'out')], base: 'synthetic-base', inputHashes: [sha256('input')], purpose: 'publication' });

test('actual Node executable exports the pinned 7-group 23-action OpenCLI contract', async () => {
  const result = spawnSync(process.execPath, [executable, '--opencli'], { encoding: 'utf8', maxBuffer: 1048576 }); assert.equal(result.status, 0); assert.equal(result.stderr, '');
  const description = JSON.parse(result.stdout); assert.equal(description.command.commands.length, 7); assert.equal(description.command.commands.flatMap(g => g.commands).length, 23);
  assert.equal(description.conventions.optionSeparator, ' '); assert.equal(Object.hasOwn(description.conventions, 'optionArgumentSeparator'), false);
  assert.equal((await validateOpenCLI(description)).valid, true);
  assert.ok(process.env.AGENT_KIT_OPENCLI_SOURCE && path.isAbsolute(process.env.AGENT_KIT_OPENCLI_SOURCE), 'Set AGENT_KIT_OPENCLI_SOURCE to an explicit absolute pinned comparison source');
  assert.equal(await verifySchemaCopy(process.env.AGENT_KIT_OPENCLI_SOURCE), true);
  for (const group of description.command.commands) for (const action of group.commands) { assert.equal(action.interactive, false); assert.deepEqual(action.exitCodes.map(c => c.code), [0, 1, 2]); }
});
test('pinned schema alteration refuses trust without retrieval', async t => {
  const root = await fixture(t); const file = path.join(root, 'schema.json'); await fs.writeFile(file, '{}');
  await assert.rejects(validateOpenCLI(opencliDescription(), file), { code: 'schema-identity' }); assert.equal(OPENCLI_SHA256.length, 64);
});
test('schema interpretation refuses external refs and distinguishes supported mismatch', async t => {
  const root = await fixture(t); const file = path.join(root, 'schema.json');
  await fs.writeFile(file, JSON.stringify({ $ref: 'https://example.invalid/schema' })); await assert.rejects(validateSchema({}, file), { code: 'unsupported-schema' });
  await fs.writeFile(file, JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' })); assert.equal((await validateSchema({}, file)).valid, false);
});
test('root group and action help and version are read-only usable', async () => {
  for (const argv of [[], ['--help'], ['--version'], ['occurrence', '--help'], ['occurrence', 'resolve', '--help']]) assert.equal((await invoke(argv)).code, 0);
  assert.equal((await invoke(['--help'], { nodeVersion: '22.0.0' })).code, 2);
});
test('strict usage rejects unknown duplicate positional and invalid numeric options', async () => {
  const bad = [['absent'], ['occurrence', 'absent'], ['--help', 'extra'], ['occurrence', 'list', '--input', 'x'], [...argsFor('occurrence', 'list'), '--input', 'x'], [...argsFor('occurrence', 'list'), '--format', 'yaml'], [...argsFor('occurrence', 'list'), '--max-bytes', '0'], [...argsFor('occurrence', 'list'), '--max-bytes', '1e3'], [...argsFor('occurrence', 'list'), '--max-input-bytes', '99999999999'], [...argsFor('occurrence', 'list'), '--input=x'], [...argsFor('occurrence', 'list'), 'extra'], [...argsFor('occurrence', 'resolve').slice(0, -1), '-1']];
  for (const args of bad) assert.equal((await invoke(args)).code, 2);
  assert.equal(parseInvocation(argsFor('occurrence', 'resolve')).options['step-index'], 0);
  assert.throws(() => positiveInteger('01')); assert.throws(() => exactKeys({ extra: 1 }, []));
});
for (const [group, actions] of Object.entries(COMMANDS)) for (const [action, spec] of Object.entries(actions)) {
  test(`absent-module contract for ${group} ${action} never returns a false implementation success`, async () => {
    const args = argsFor(group, action); if (spec.mutation) args.push('--allow-write', '--approval', 'synthetic-locator');
    const result = await invoke(args, { load: async () => { throw new KitError('unavailable-group', 'Synthetic absent module'); } }); assert.equal(result.code, 2); assert.equal(result.value.outcome, 'unavailable');
    assert.equal(result.value.diagnostics[0].code, spec.mutation ? 'unavailable-adapter' : 'unavailable-group');
  });
  if (spec.mutation || spec.optional.includes('output-root')) test(`${group} ${action} mutation forms deny missing authority before dispatch`, async () => {
    const args = argsFor(group, action); if (!spec.mutation) args.push('--output-root', 'fixture-output');
    let called = false; const load = async () => { called = true; throw Error('unexpected'); };
    assert.equal((await invoke(args, { load })).code, 2); assert.equal(called, false);
    assert.equal((await invoke([...args, '--allow-write', '--approval', 'self-declared.json'], { load })).code, 2); assert.equal(called, false);
  });
}
test('opt-in cache publication requires external authority even for a read-only action', async () => {
  assert.equal((await invoke([...argsFor('occurrence', 'list'), '--cache-root', 'fixture'])).code, 2);
  assert.equal((await invoke([...argsFor('occurrence', 'list'), '--cache-root', 'fixture', '--allow-write', '--approval', 'self-declared.json'])).value.diagnostics[0].code, 'unavailable-adapter');
});
test('group API preserves 0 1 2 and JSON text facts with no raw exception payload', async () => {
  for (const [outcome, code] of [['success', 0], ['mismatch', 1], ['unavailable', 2], ['denied', 2]]) {
    const result = envelope('occurrence', 'list', { outcome, data: { identity: 'synthetic', count: 2, axes: unprovenAxes() } });
    const load = async () => async () => result; const json = await invoke(argsFor('occurrence', 'list'), { load }); assert.equal(json.code, code);
    let text = ''; assert.equal(await runCLI([...argsFor('occurrence', 'list'), '--format', 'text'], { load, output: s => { text = s; } }), code);
    for (const [k, v] of Object.entries(json.value)) assert.ok(text.includes(`${k}: ${canonicalJSON(v)}`)); assert.equal(exitFor(result), code);
  }
  const bad = await invoke(argsFor('occurrence', 'list'), { load: async () => async () => { throw Error('password=sentinel'); } }); assert.equal(bad.code, 2); assert.equal(bad.text.includes('sentinel'), false);
  assert.equal((await invoke(argsFor('occurrence', 'list'), { load: async () => async () => ({ outcome: 'success' }) })).code, 2);
});
test('redaction precedes bounded output digest and preserves explicit truncation', () => {
  const result = envelope('workspace', 'verify', { outcome: 'mismatch', data: { token: 'sentinel', text: 'Bearer abcDEF123 password=sentinel', large: 'x'.repeat(10000) } });
  for (const format of ['json', 'text']) { const output = render(result, { format, maxBytes: 1024, secrets: ['sentinel'] }); assert.ok(Buffer.byteLength(output) <= 1024); assert.equal(output.includes('sentinel'), false); assert.ok(output.includes('output-truncated')); assert.ok(output.includes('sha256')); }
  assert.deepEqual(redact({ password: 'sentinel' }), { password: '[REDACTED]' }); assert.equal(redact('text sentinel', ['sentinel']), 'text [REDACTED]');
});
test('bounded immutable reads verify bytes mode hash and reject unsupported inputs', async t => {
  const root = await fixture(t); const file = path.join(root, 'input.json'); await fs.writeFile(file, '{"a":1}', { mode: 0o644 });
  const snapshot = await readSnapshot(file); assert.equal(snapshot.sha256, sha256('{"a":1}')); assert.equal(snapshot.length, 7); assert.equal(snapshot.mode, 0o644); assert.equal((await readJSON(file)).value.a, 1); assert.equal((await hashFile(file)).sha256, snapshot.sha256);
  await assert.rejects(readSnapshot(file, { maxBytes: 2 }), { code: 'input-bound' }); await assert.rejects(readSnapshot(root), { code: 'unsafe-input' }); await assert.rejects(readSnapshot(path.join(root, 'missing')), { code: 'unreadable-input' });
  await fs.writeFile(file, Buffer.from([0xff])); await assert.rejects(readJSON(file), { code: 'invalid-json' });
});
test('FIFO input without a writer fails promptly in an isolated child', async t => {
  const root = await fixture(t); const fifo = path.join(root, 'input.fifo');
  const creation = spawnSync('mkfifo', [fifo], { encoding: 'utf8', timeout: 3000 }); assert.equal(creation.status, 0);
  const helper = path.join(root, 'read.mjs');
  const moduleURL = new URL('../common/core.mjs', import.meta.url).href;
  await fs.writeFile(helper, `import { readSnapshot } from ${JSON.stringify(moduleURL)};\ntry { await readSnapshot(${JSON.stringify(fifo)}); process.exitCode = 1; } catch(e) { if (e.code !== 'unsafe-input') process.exitCode = 2; }\n`);
  const result = spawnSync(process.execPath, [helper], { encoding: 'utf8', timeout: 3000 }); assert.equal(result.error, undefined); assert.equal(result.status, 0);
});
test('relative members reject traversal absolute paths and alternate separators', () => {
  for (const p of ['/abs', '../escape', 'a/../b', './a', 'a//b', 'a\\b', 'C:/a', 'a\0b', 'a/']) assert.throws(() => memberPath(p), { code: 'unsafe-path' }); assert.equal(memberPath('a/b'), 'a/b');
});
test('symlinks loops hardlinks and repository control write paths are refused', async t => {
  const root = await fixture(t); const input = path.join(root, 'input'); await fs.writeFile(input, 'immutable');
  const link = path.join(root, 'link'); await fs.symlink(input, link); await assert.rejects(readSnapshot(link), { code: 'unsafe-path' });
  const loop = path.join(root, 'loop'); await fs.symlink(loop, loop); await assert.rejects(canonicalPath(loop), { code: 'unsafe-path' });
  const alias = path.join(root, 'alias'); await fs.link(input, alias); await assert.rejects(assertWritePath(alias), { code: 'unsafe-path' }); await assert.rejects(readSnapshot(alias, { rejectHardlinks: true }), { code: 'unsafe-input' });
  await assert.rejects(assertWritePath(path.join(root, '.git', 'index')), { code: 'unsafe-path' }); await assert.rejects(confinedPath(root, '../input'), { code: 'unsafe-path' });
  assert.equal(await confinedPath(root, 'input'), input);
});
test('JSON request format is never authority and absent provider never publishes', async t => {
  const root = await fixture(t); const request = requestFor(root); assert.equal(validateWriteRequest(request).digest.length, 64); let published = false;
  await assert.rejects(withMutation({ request, options: { 'allow-write': true, approval: 'self-declared.json' }, freshCheck: async () => {}, publish: async () => { published = true; } }), { code: 'unavailable-adapter' }); assert.equal(published, false); assert.deepEqual(await fs.readdir(root), []);
  assert.throws(() => createAdapters({ authorization: { version: '1.0.0', identity: 'self-declared' } }), { code: 'adapter-contract' });
});
test('trusted synthetic fixture provider holds coordination through publication and final readback', async t => {
  const root = await fixture(t); const log = []; const request = requestFor(root); const adapters = authority(log);
  const value = await withMutation({ request, adapters, options: { 'allow-write': true, approval: 'test-only' }, freshCheck: async () => log.push('fresh'), publish: async ({ assertHeld }) => { await assertHeld(); await fs.writeFile(request.paths[0], 'candidate', { flag: 'wx' }); assert.equal(await fs.readFile(request.paths[0], 'utf8'), 'candidate'); log.push('readback'); return 'synthetic-only'; } });
  assert.equal(value, 'synthetic-only'); assert.ok(log.indexOf('fresh') > log.indexOf('acquire')); assert.ok(log.indexOf('readback') < log.indexOf('release'));
});
test('denied authority lost coordination protected overlaps and changed parents stop before publication', async t => {
  const root = await fixture(t); const request = requestFor(root); const options = { 'allow-write': true, approval: 'test-only' }; let published = false; const publish = async () => { published = true; }; const freshCheck = async () => {};
  await assert.rejects(withMutation({ request, options, adapters: authority([], { authenticate: false }), freshCheck, publish }), { code: 'mutation-denied' });
  await assert.rejects(withMutation({ request, options, adapters: authority([], { held: false }), freshCheck, publish }), { code: 'mutation-denied' });
  await assert.rejects(withMutation({ request, options, adapters: authority(), protectedPaths: [root], freshCheck, publish }), { code: 'mutation-denied' });
  await assert.rejects(withMutation({ request, options, adapters: authority(), freshCheck: async () => fs.symlink(root, request.paths[0]), publish }), { code: 'unsafe-path' }); assert.equal(published, false);
});
test('immutable cache integrity and every input axis control hits without publishing records', () => {
  const descriptor = { version: '1.0.0', inputHashes: [sha256('a')], schemaHashes: [sha256('s')], validator: { identity: 'fixture-validator', version: '1' }, configuration: { version: '1', value: { strict: true } } };
  const record = cacheRecord(descriptor, { valid: true, diagnostics: [] }); assert.equal(inspectCache(record, descriptor).hit, true);
  for (const change of [d => { d.inputHashes[0] = sha256('b'); }, d => { d.schemaHashes[0] = sha256('t'); }, d => { d.validator.version = '2'; }, d => { d.validator.identity = 'other'; }, d => { d.configuration.version = '2'; }, d => { d.configuration.value.strict = false; }, d => { d.version = '2.0.0'; }]) {
    const altered = structuredClone(descriptor); change(altered); assert.equal(inspectCache(record, altered).hit, false);
  }
  assert.equal(inspectCache({ ...record, sha256: sha256('poison') }, descriptor).hit, false); const incomplete = { ...record }; delete incomplete.findings; assert.equal(inspectCache(incomplete, descriptor).hit, false);
  assert.throws(() => immutableKey({ ...descriptor, head: 'live' }), { code: 'input-shape' }); assert.throws(() => cacheRecord(descriptor, { valid: true, diagnostics: [], approval: 'live' }), { code: 'input-shape' });
});
test('first restriction stops local continuation and authentic enforcement remains external', async () => {
  let stops = 0; const adapters = createAdapters({ harness: { version: '1.0.0', identity: 'synthetic:test-only', verifyReceipt: async () => true, stopScheduling: async () => { stops++; } } });
  const boundary = restrictionBoundary(adapters); assert.deepEqual(await boundary.accept({ status: 200 }), { stopped: false, authority: 'unverified' });
  assert.equal((await boundary.accept({ status: 402, code: 'DAILY_CAP_EXCEEDED' })).stopped, true); assert.equal(stops, 1); assert.throws(() => boundary.assertRunnable(), { code: 'restriction-stopped' }); await assert.rejects(boundary.accept({ status: 402 }), { code: 'restriction-stopped' }); assert.equal(stops, 1);
  const unavailable = restrictionBoundary(); await assert.rejects(unavailable.accept({ restricted: true }), { code: 'unavailable-adapter' }); assert.equal(unavailable.stopped, true);
});
test('common manifest shape does not promote independent result axes or authorize domain interpretation', async () => {
  const manifest = createManifest('workspace'); assert.equal((await validateManifest(manifest, { kind: 'workspace' })).valid, true); assert.equal(manifest.axes.targetOutcome, null); assert.equal(manifest.axes.completeDeliverable, 'unproven');
  const bad = { ...manifest, version: '2.0.0' }; assert.equal((await validateManifest(bad)).valid, false);
  const artifact = { path: '../escape', sha256: sha256('x'), length: 1, mode: '100644', role: 'source', sourceIdentity: 'synthetic' }; await assert.rejects(validateManifest({ ...manifest, artifacts: [artifact] }), { code: 'unsafe-path' });
  await assert.rejects(validateManifest({ ...manifest, sources: [{ kind: 'committed', identity: 'base', sha256: sha256('x') }] }), { code: 'input-shape' });
});
test('opaque semantic refs remain metadata and dereferenced proof fails closed', async () => {
  const reference = 'result:fixture#1'; assert.equal(validateRefMetadata({ reference, resolution: 'unresolved' }).reference, reference); await assert.rejects(resolveProof(reference, emptyAdapters), { code: 'unavailable-adapter' });
});
test('exact pair Git contract requires expected-old-HEAD CAS and preservation proof', () => {
  const old = 'a'.repeat(40); const request = { version: '1.0.0', operationId: 'fixture', ref: 'refs/heads/fixture', expectedOldHead: old, newCommit: 'b'.repeat(40), expectedParent: old, expectedTree: 'c'.repeat(40), paths: ['a.mjs', 'b.mjs'], preservationHash: sha256('index and unrelated content') };
  assert.equal(validateCommitRequest(request), request); assert.throws(() => validateCommitRequest({ ...request, expectedParent: 'd'.repeat(40) }), { code: 'input-shape' }); assert.throws(() => validateCommitRequest({ ...request, paths: ['a.mjs'] }), { code: 'input-shape' });
  for (const operationId of [1, [], {}, true, '']) assert.throws(() => validateCommitRequest({ ...request, operationId }), { code: 'input-shape' });
  for (const ref of ['refs/heads/.hidden', 'refs/heads/topic.', 'refs/heads/topic.lock/child', 'refs/heads/a b', 'refs/heads/a@{b', 'refs/heads/a\\\\b', 'refs/heads/a..b', 'refs/heads/a?b', 'refs/heads/a[b', 'refs/heads/']) assert.throws(() => validateCommitRequest({ ...request, ref }), { code: 'input-shape' });
});
test('journal recovery classifies exact preimages candidates and contradictions without writes', () => {
  const pre = sha256('pre'); const candidate = sha256('candidate'); const journal = { version: '1.0.0', operationId: 'fixture', proposalHash: sha256('proposal'), preservationHash: sha256('state'), state: 'recovery-required', files: [{ path: 'a.json', preimageHash: pre, candidateHash: candidate, published: true, readbackHash: candidate }, { path: 'b.json', preimageHash: pre, candidateHash: candidate, published: false, readbackHash: null }] };
  assert.equal(validateJournal(journal), journal); assert.deepEqual(classifyRecovery(journal, [candidate, pre]).map(r => r.state), ['candidate', 'preimage']); assert.throws(() => classifyRecovery(journal, [candidate, sha256('unrelated')]), { code: 'recovery-required' }); assert.throws(() => validateJournal({ ...journal, state: 'completed' }), { code: 'input-shape' });
});
test('preservation digest includes path bytes modes and category independent of enumeration', () => {
  const a = { path: 'a', sha256: sha256('a'), mode: '100644', kind: 'staged' }; const b = { path: 'b', sha256: sha256('b'), mode: '100644', kind: 'ignored' };
  assert.equal(preservationDigest([a, b]), preservationDigest([b, a])); assert.notEqual(preservationDigest([a, b]), preservationDigest([{ ...a, mode: '100755' }, b]));
});

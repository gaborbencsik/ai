import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { execute } from './index.mjs';
import { CLI, fixture, json, providers, authority, context, child, hostChild, evidenceFixture, codeFixture, gitFixture } from './test-fixtures.mjs';
import { sha256, canonicalJSON, render, fail } from '../../common/core.mjs';
import { schemaCheck, resultOf, publishDirectory } from './io.mjs';
import { git, committedBytes, ignoredAt } from './git.mjs';
import { createAdapters, restrictionBoundary } from '../../common/adapters.mjs';
import { immutableKey, cacheRecord, inspectCache } from '../../common/validation.mjs';

const pack = (f, adapters, extra = {}) => execute({ action: 'pack', options: { manifest: f.input, 'source-root': f.sourceRoot, 'output-root': f.output, 'allow-write': true, approval: 'fixture-approval', ...extra }, context: context(adapters) });
const verify = (f, adapters) => execute({ action: 'verify', options: { manifest: path.join(f.output, 'manifest.json') }, context: context(adapters) });
const compare = (left, right, adapters) => execute({ action: 'compare-code', options: { left, right }, context: context(adapters) });

test('evidence-pack-success [synthetic counterpart; authentic selection gated] and CLI child', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const c = hostChild(root, ['evidence', 'pack', '--manifest', f.input, '--source-root', f.sourceRoot, '--output-root', f.output, '--allow-write', '--approval', 'fixture-approval']);
  assert.equal(c.status, 0); assert.deepEqual((await fs.readdir(f.output)).sort(), ['manifest.json', 'report.txt']); assert.equal(c.result.data.references[0].reference, 'result:discover-opencli-contract#1'); assert.equal(c.result.data.references[0].resolution, 'unresolved');
});
test('evidence-verify-success / opaque-reference-metadata / qualification-not-complete [synthetic counterparts]', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); f.manifest.axes.qualification = 'passed'; f.manifest.axes.helperOnly = true; await json(root, 'inclusion.json', f.manifest);
  assert.equal((await pack(f, providers(root))).outcome, 'success'); const c = child(['evidence', 'verify', '--manifest', path.join(f.output, 'manifest.json')]);
  assert.equal(c.status, 0); assert.equal(c.result.data.axes.sourceExecution, 'not_run'); assert.equal(c.result.data.axes.targetOutcome, null); assert.equal(c.result.data.axes.completeDeliverable, 'unproven'); assert.equal(c.result.data.references[0].resolution, 'unresolved');
});
test('evidence-pack-negative explicit ignored inclusion and secret declaration', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root, { ignored: true }); f.manifest.data.inclusion[0].includeIgnored = false; await json(root, 'inclusion.json', f.manifest);
  assert.equal((await pack(f, providers(root))).outcome, 'denied'); await assert.rejects(fs.stat(f.output));
  f.manifest.data.inclusion[0].includeIgnored = true; await fs.writeFile(path.join(f.sourceRoot, 'report.txt'), 'password=sentinel-private\n'); await json(root, 'inclusion.json', f.manifest);
  const r = await pack(f, providers(root)); assert.equal(r.outcome, 'denied'); assert.ok(!canonicalJSON(r).includes('sentinel-private')); assert.equal(hostChild(root, ['evidence', 'pack', '--manifest', f.input, '--source-root', f.sourceRoot, '--output-root', f.output, '--allow-write', '--approval', 'fixture-approval']).status, 2);
});
test('addition cache cannot overlap protected source root before domain validation', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const before = await fs.readdir(f.sourceRoot);
  const r = await pack(f, providers(root), { 'cache-root': path.join(f.sourceRoot, 'cache') }); assert.equal(r.outcome, 'denied'); assert.equal(r.diagnostics[0].code, 'mutation-denied'); assert.deepEqual(await fs.readdir(f.sourceRoot), before); await assert.rejects(fs.stat(f.output));
});
test('addition staging and cleanup are explicit authorization/lease paths', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const controls = {}; const r = await pack(f, providers(root, {}, controls)); assert.equal(r.outcome, 'success');
  assert.equal(controls.request.paths.length, 2); assert.equal(controls.request.paths[0], f.output); assert.equal(path.dirname(controls.request.paths[1]), path.dirname(f.output)); assert.ok(path.basename(controls.request.paths[1]).startsWith('.agent-kit-')); await assert.rejects(fs.stat(controls.request.paths[1]));
});
test('addition actual repository ignore policy is checked, no implicit sibling inclusion', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); gitFixture(f.sourceRoot, ['init', '-q']); await fs.writeFile(path.join(f.sourceRoot, '.gitignore'), '*.txt\n');
  assert.equal((await pack(f, providers(root))).outcome, 'denied'); f.manifest.data.inclusion[0].includeIgnored = true; await json(root, 'inclusion.json', f.manifest); assert.equal((await pack(f, providers(root))).outcome, 'success'); assert.deepEqual((await fs.readdir(f.output)).sort(), ['manifest.json', 'report.txt']);
});
test('evidence-verify-negative missing/stale/extra artifacts', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); await pack(f, providers(root)); await fs.writeFile(path.join(f.output, 'report.txt'), 'tampered'); await fs.writeFile(path.join(f.output, 'extra.txt'), 'extra');
  let r = await verify(f, providers(root)); assert.equal(r.outcome, 'mismatch'); assert.ok(r.diagnostics.some(d => d.code === 'extra-artifact')); assert.equal(child(['evidence', 'verify', '--manifest', path.join(f.output, 'manifest.json')]).status, 1);
  await fs.rm(path.join(f.output, 'report.txt')); r = await verify(f, providers(root)); assert.ok(r.diagnostics.some(d => d.code === 'missing-artifact'));
});
test('evidence-compare-code-success / equality ignores prose and dirty target', async t => {
  const root = await fixture(t); const m = await codeFixture(root); const left = await json(root, 'left.json', m); m.data.prose = 'different diff serialization'; const right = await json(root, 'right.json', m); await fs.writeFile(path.join(m.data.repo, 'a.mjs'), 'dirty target is not proof\n');
  const beforeIndex = await fs.readFile(path.join(m.data.repo, '.git/index')); const beforeHead = gitFixture(m.data.repo, ['rev-parse', 'HEAD']); const beforeDirty = await fs.readFile(path.join(m.data.repo, 'a.mjs'));
  const c = child(['evidence', 'compare-code', '--left', left, '--right', right]); assert.equal(c.status, 0); assert.equal(c.result.data.equal, true); assert.equal(c.result.data.proseDifferent, true); assert.deepEqual(c.result.data.differences, []);
  assert.deepEqual(await fs.readFile(path.join(m.data.repo, '.git/index')), beforeIndex); assert.equal(gitFixture(m.data.repo, ['rev-parse', 'HEAD']), beforeHead); assert.deepEqual(await fs.readFile(path.join(m.data.repo, 'a.mjs')), beforeDirty);
});
test('evidence-compare-code-negative exact mode and byte differences', async t => {
  const root = await fixture(t); const m = await codeFixture(root); const left = await json(root, 'left.json', m); await fs.writeFile(path.join(m.data.repo, 'a.mjs'), 'export const value = 9;\n'); await fs.chmod(path.join(m.data.repo, 'b.mjs'), 0o755);
  gitFixture(m.data.repo, ['add', 'a.mjs', 'b.mjs']); gitFixture(m.data.repo, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture changed']);
  const commit = gitFixture(m.data.repo, ['rev-parse', 'HEAD']); m.data.commit = commit; m.sources[0].commit = commit; m.sources[0].sha256 = sha256(commit);
  for (const a of m.artifacts) { const bytes = await fs.readFile(path.join(m.data.repo, a.path)); a.sha256 = sha256(bytes); a.length = bytes.length; a.blob = gitFixture(m.data.repo, ['rev-parse', `${commit}:${a.path}`]); if (a.path === 'b.mjs') a.mode = '100755'; }
  const right = await json(root, 'right.json', m); const r = await compare(left, right, providers(root)); assert.equal(r.outcome, 'mismatch'); assert.equal(r.data.differences.length, 2); assert.equal(child(['evidence', 'compare-code', '--left', left, '--right', right]).status, 1);
});
test('opaque-semantic-ref requested proof unavailable, verified trusted test resolver independent bytes', async t => {
  const root = await fixture(t); const m = await codeFixture(root); m.data.references = [{ reference: 'result:discover-opencli-contract#1', resolution: 'unresolved' }]; m.data.requestedProof = 'dereferenced'; const file = await json(root, 'code.json', m);
  const r = await compare(file, file, providers(root)); assert.equal(r.outcome, 'unavailable'); assert.equal(r.diagnostics[0].code, 'unavailable-proof'); assert.equal(child(['evidence', 'compare-code', '--left', file, '--right', file]).status, 2);
  const a = m.artifacts[0]; const resolver = { version: '1.0.0', identity: 'synthetic-exact-resolver-only', async resolve({ reference }) { return { reference, source: { repo: m.data.repo, commit: m.data.commit, path: a.path, blob: a.blob, sha256: a.sha256, length: a.length, mode: a.mode } }; } };
  assert.equal((await compare(file, file, providers(root, { resolver }))).outcome, 'success'); resolver.resolve = async () => ({ reference: 'result:wrong#1', source: {} }); assert.equal((await compare(file, file, providers(root, { resolver }))).outcome, 'unavailable');
});
test('explicit-sensitive-inclusion [synthetic handling only]', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root, { secret: true });
  const sensitive = { version: '1.0.0', identity: 'synthetic-sensitive-handler-only', async authorize() { return true; }, async restrict({ root }) { await fs.chmod(root, 0o700); return true; } };
  const r = await pack(f, providers(root, { sensitive })); assert.equal(r.outcome, 'success'); assert.ok(!render(r).includes('sentinel-private')); assert.equal((await fs.stat(f.output)).mode & 0o077, 0); assert.equal((await verify(f, providers(root))).outcome, 'success');
});
test('all-mutation-guards path mismatch / revoked / existing / overlap / default no authority', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); assert.equal(child(['evidence', 'pack', '--manifest', f.input, '--source-root', f.sourceRoot, '--output-root', f.output, '--allow-write', '--approval', 'fixture-approval']).status, 2);
  assert.equal((await pack(f, providers(root), { approval: 'wrong' })).outcome, 'denied'); assert.equal((await pack(f, providers(root, {}, { revokeAt: 2 }))).outcome, 'denied'); await assert.rejects(fs.stat(f.output));
  assert.equal((await pack(f, providers(root), { 'output-root': path.join(f.sourceRoot, 'inside') })).outcome, 'denied'); await fs.mkdir(f.output); assert.equal((await pack(f, providers(root))).outcome, 'denied');
});
test('traversal-links-and-root-races / hardlink input / symlink component', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const original = await fs.readFile(path.join(f.sourceRoot, 'report.txt')); f.manifest.artifacts[0].path = '../escape'; f.manifest.data.inclusion[0].path = '../escape'; await json(root, 'inclusion.json', f.manifest); assert.equal((await pack(f, providers(root))).outcome, 'unavailable');
  f.manifest.artifacts[0].path = 'report.txt'; f.manifest.data.inclusion[0].path = 'report.txt'; await json(root, 'inclusion.json', f.manifest); await fs.link(path.join(f.sourceRoot, 'report.txt'), path.join(root, 'alias')); assert.equal((await pack(f, providers(root))).outcome, 'unavailable'); await fs.rm(path.join(root, 'alias')); await fs.rm(path.join(f.sourceRoot, 'report.txt')); await fs.symlink(f.input, path.join(f.sourceRoot, 'report.txt')); assert.equal((await pack(f, providers(root))).outcome, 'unavailable'); assert.deepEqual(JSON.parse(await fs.readFile(f.input, 'utf8')), f.manifest); assert.ok(original.length);
});
test('cache-hit-and-input-invalidation / cache-poison-and-live-guard [synthetic immutable validation]', async t => {
  const root = await fixture(t); const schema = path.join(root, 'schema.json'); await json(root, 'schema.json', { '$schema': 'https://json-schema.org/draft/2020-12/schema', type: 'string' }); const options = { 'cache-root': path.join(root, 'cache'), 'allow-write': true, approval: 'fixture-approval' }; const adapters = providers(root);
  const args = { options, adapters, inputHashes: [sha256('one')], configuration: { scope: 'synthetic' } };
  assert.equal((await schemaCheck('value', schema, args)).cache, 'cache-miss'); assert.equal((await schemaCheck('value', schema, args)).cache, 'verified-hit'); assert.equal((await schemaCheck('changed', schema, { ...args, inputHashes: [sha256('two')] })).cache, 'cache-miss');
  const entries = await fs.readdir(options['cache-root']);
  for (const entry of entries) { const file = path.join(options['cache-root'], entry); const record = JSON.parse(await fs.readFile(file, 'utf8')); if (record.descriptor.inputHashes[0] === sha256('one')) await fs.writeFile(file, '{}'); }
  assert.notEqual((await schemaCheck('value', schema, args)).cache, 'verified-hit');
  for (const entry of entries) { const file = path.join(options['cache-root'], entry); if ((await fs.readFile(file, 'utf8')) === '{}') await fs.writeFile(file, '{malformed'); }
  assert.equal((await schemaCheck('value', schema, args)).cache, 'cache-miss-invalid-record');
  const f = await evidenceFixture(root); assert.equal((await pack(f, providers(root, {}, { revokeAt: 2 }))).outcome, 'denied'); await assert.rejects(fs.stat(f.output));
});
test('evidence-compare-code-success [review #3 hostile inherited Git variables/configuration/replacements]', async t => {
  const root = await fixture(t); const m = await codeFixture(root); const a = m.artifacts[0]; const b = m.artifacts[1];
  await fs.writeFile(path.join(m.data.repo, '.gitignore'), '*.mjs\n'); gitFixture(m.data.repo, ['replace', a.blob, b.blob]);
  const home = path.join(root, 'home'); await fs.mkdir(home); await fs.writeFile(path.join(home, '.gitconfig'), '[core]\nworktree = /invalid-fixture-global-worktree\n');
  const hostile = { GIT_DIR: path.join(root, 'wrong.git'), GIT_WORK_TREE: path.join(root, 'wrong-worktree'), GIT_COMMON_DIR: path.join(root, 'wrong-common'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: path.join(root, 'wrong-config-worktree'), GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_NO_REPLACE_OBJECTS: '0', GIT_ALLOW_PROTOCOL: 'all', HOME: home };
  const previous = Object.fromEntries(Object.keys(hostile).map(key => [key, process.env[key]]));
  try { Object.assign(process.env, hostile); const p = await committedBytes({ repo: m.data.repo, commit: m.data.commit, ...a }); assert.equal(p.matches, true); assert.equal(await ignoredAt(m.data.repo, a.path), true); }
  finally { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});
test('evidence-compare-code-negative [review #3 missing promisor blob never fetches or writes objects]', async t => {
  const root = await fixture(t); const m = await codeFixture(root); const marker = path.join(root, 'remote-called'); const helpers = path.join(root, 'helpers'); await fs.mkdir(helpers);
  await fs.writeFile(path.join(helpers, 'git-remote-fixtureblocked'), `#!/bin/sh\nprintf called > '${marker}'\nexit 86\n`, { mode: 0o755 });
  gitFixture(m.data.repo, ['config', 'core.repositoryformatversion', '1']); gitFixture(m.data.repo, ['config', 'extensions.partialClone', 'origin']); gitFixture(m.data.repo, ['config', 'remote.origin.promisor', 'true']); gitFixture(m.data.repo, ['config', 'remote.origin.url', 'fixtureblocked::never-network']); gitFixture(m.data.repo, ['config', 'protocol.fixtureblocked.allow', 'always']);
  const a = m.artifacts[0]; await fs.rm(path.join(m.data.repo, '.git/objects', a.blob.slice(0, 2), a.blob.slice(2)));
  const objects = path.join(m.data.repo, '.git/objects'); const before = (await fs.readdir(objects, { recursive: true })).sort(); const oldPath = process.env.PATH; process.env.PATH = helpers + path.delimiter + oldPath;
  try { await assert.rejects(git(m.data.repo, ['cat-file', 'blob', a.blob]), { code: 'unavailable-proof' }); } finally { process.env.PATH = oldPath; }
  await assert.rejects(fs.stat(marker)); assert.deepEqual((await fs.readdir(objects, { recursive: true })).sort(), before);
});
test('cache-poison-and-live-guard [review #7 oversized regular record is retained explicit miss, unsafe aliases denied]', async t => {
  const root = await fixture(t); const schema = await json(root, 'small-schema.json', { type: 'string' }); const cache = path.join(root, 'cache'); const options = { 'cache-root': cache, 'allow-write': true, approval: 'fixture-approval' }; const args = { options, adapters: providers(root), inputHashes: [sha256('source')], configuration: { scope: 'synthetic' } };
  await schemaCheck('fresh-source', schema, args); const file = path.join(cache, (await fs.readdir(cache))[0]); const oversized = Buffer.alloc(4096, 120); await fs.writeFile(file, oversized);
  const checked = await schemaCheck('fresh-source', schema, { ...args, options: { ...options, 'max-input-bytes': 128 }, adapters: createAdapters() }); assert.equal(checked.valid, true); assert.equal(checked.cache, 'cache-miss-oversized-record'); assert.deepEqual(await fs.readFile(file), oversized);
  const negative = await schemaCheck(42, schema, { ...args, options: { ...options, 'max-input-bytes': 128 }, adapters: createAdapters() }); assert.equal(negative.valid, false); assert.equal(negative.cache, 'cache-miss-oversized-record');
  const alias = path.join(root, 'hardlink'); await fs.link(file, alias); await assert.rejects(schemaCheck('fresh-source', schema, { ...args, options: { ...options, 'max-input-bytes': 128 } }), { code: 'unsafe-input' }); await fs.rm(alias);
  await fs.rename(file, path.join(root, 'record')); await fs.symlink(path.join(root, 'record'), file); await assert.rejects(schemaCheck('fresh-source', schema, args), { code: 'unsafe-path' });
});
test('all-mutation-guards [shared release failure retains published evidence/cache facts, no retry/raw error]', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); let releases = 0; const base = authority(root); const adapters = createAdapters({ authorization: { ...base, async release(args) { releases++; await base.release(args); throw new Error('PRIVATE_RELEASE_SENTINEL'); } } });
  const r = await pack(f, adapters); assert.equal(r.outcome, 'denied'); assert.equal(r.diagnostics[0].code, 'coordination-release-failed'); assert.equal(r.data.publication.published, true); assert.equal(r.data.publication.verified, true); assert.equal(r.data.publication.root, f.output); assert.equal(releases, 1); assert.equal((await verify(f, providers(root))).outcome, 'success'); assert.ok(!render(r).includes('PRIVATE_RELEASE_SENTINEL'));
  const schema = await json(root, 'release-schema.json', { type: 'string' }); const cache = path.join(root, 'release-cache'); const cached = await resultOf('evidence', 'verify', () => schemaCheck('source', schema, { options: { 'cache-root': cache, 'allow-write': true, approval: 'fixture-approval' }, adapters, inputHashes: [sha256('source')] }));
  assert.equal(cached.outcome, 'denied'); assert.equal(cached.data.cachePersistence.persisted, true); assert.equal(cached.data.cachePersistence.verified, true); assert.equal(sha256(await fs.readFile(cached.data.cachePersistence.cacheFile)), cached.data.cachePersistence.sha256); assert.equal(releases, 2); assert.deepEqual(await fs.readdir(cache), [cached.data.cachePersistence.key + '.json']);
  const primary = await resultOf('evidence', 'pack', () => publishDirectory({ group: 'evidence', action: 'pack', options: { 'output-root': path.join(root, 'not-published'), 'allow-write': true, approval: 'fixture-approval' }, adapters, sources: [{ sha256: sha256('source') }], protectedPaths: [], files: [], base: sha256('source'), freshCheck: async () => fail('fixture-preflight', 'Safe primary fixture diagnostic', 1) }));
  assert.equal(primary.outcome, 'denied'); assert.deepEqual(primary.diagnostics.map(d => d.code), ['fixture-preflight', 'coordination-release-failed']); assert.equal(primary.data, null); await assert.rejects(fs.stat(path.join(root, 'not-published'))); assert.equal(releases, 3); assert.ok(!render(primary).includes('PRIVATE_RELEASE_SENTINEL'));
});
test('cache-hit-and-input-invalidation all immutable descriptor identities [additional pure cases]', () => {
  const descriptor = { version: '1.0.0', inputHashes: [sha256('input')], schemaHashes: [sha256('schema')], validator: { identity: 'synthetic-validator', version: '1' }, configuration: { version: '1.0.0', value: { scope: 'synthetic' } } };
  const record = cacheRecord(descriptor, { valid: true, diagnostics: [] }); assert.equal(inspectCache(record, descriptor).hit, true);
  for (const changed of [{ ...descriptor, inputHashes: [sha256('other')] }, { ...descriptor, schemaHashes: [sha256('other')] }, { ...descriptor, validator: { identity: 'other', version: '1' } }, { ...descriptor, validator: { identity: 'synthetic-validator', version: '2' } }, { ...descriptor, configuration: { version: '2', value: {} } }, { ...descriptor, configuration: { version: '1.0.0', value: { scope: 'other' } } }]) { assert.notEqual(immutableKey(changed), immutableKey(descriptor)); assert.equal(inspectCache(record, changed).hit, false); }
  assert.equal(inspectCache({ ...record, findings: { valid: false, diagnostics: [] } }, descriptor).hit, false);
});
test('first-proxy-restriction / nonrestriction-and-out-of-scope [offline contract only]', async () => {
  let requests = 0; let stops = 0;
  const harness = { version: '1.0.0', identity: 'synthetic-harness-only', async verifyReceipt() { return true; }, async stopScheduling() { stops++; } };
  const boundary = restrictionBoundary(createAdapters({ harness }));
  assert.equal((await boundary.accept({ restricted: false })).stopped, false);
  boundary.assertRunnable(); requests++; const stopped = await boundary.accept({ status: 402, code: 'DAILY_CAP_EXCEEDED' });
  assert.equal(stopped.terminal, true); assert.throws(() => boundary.assertRunnable(), { code: 'restriction-stopped' });
  assert.equal(requests, 1); assert.equal(stops, 1);
  const missing = restrictionBoundary(); await assert.rejects(missing.accept({ status: 402 }), { code: 'unavailable-adapter' }); assert.equal(missing.stopped, true); assert.throws(() => missing.assertRunnable(), { code: 'restriction-stopped' });
});
test('usage-and-missing-input [all nine owned action counterparts, CLI exit 2]', async t => {
  const root = await fixture(t); const missing = path.join(root, 'missing.json');
  for (const args of [
    ['runtime', 'check', '--manifest', missing, '--runtime-root', root], ['runtime', 'locate', '--input', missing], ['runtime', 'attest', '--manifest', missing, '--runtime-root', root],
    ['evidence', 'pack', '--manifest', missing, '--source-root', root, '--output-root', path.join(root, 'output'), '--allow-write', '--approval', 'fixture-approval'], ['evidence', 'verify', '--manifest', missing], ['evidence', 'compare-code', '--left', missing, '--right', missing],
    ['metrics', 'extract', '--input', missing], ['metrics', 'summarize', '--manifest', missing], ['metrics', 'compare', '--left', missing, '--right', missing]
  ]) { const c = hostChild(root, args); assert.equal(c.status, 2); assert.equal(c.result.diagnostics[0].code, 'unreadable-input'); }
  assert.deepEqual(await fs.readdir(root), []);
});
test('json-text-parity [evidence counterpart with real CLI children]', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); await pack(f, providers(root)); const args = ['evidence', 'verify', '--manifest', path.join(f.output, 'manifest.json')]; const expected = child(args);
  const c = spawnSync(process.execPath, [CLI, ...args, '--format', 'text'], { encoding: 'utf8', timeout: 15000 }); assert.equal(c.status, 0);
  const parsed = Object.fromEntries(c.stdout.trimEnd().split('\n').map(line => { const at = line.indexOf(': '); return [line.slice(0, at), JSON.parse(line.slice(at + 2))]; })); assert.deepEqual(parsed, expected.result);
});
test('traversal-links-and-root-races [publication parent switched after inspection]', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const parent = path.join(root, 'destination'); await fs.mkdir(parent); f.output = path.join(parent, 'pack'); const before = await fs.readFile(path.join(f.sourceRoot, 'report.txt'));
  const controls = { async atCheck(count) { if (count === 4) { await fs.rename(parent, path.join(root, 'retained-staging')); await fs.symlink(f.sourceRoot, parent); } } };
  const r = await pack(f, providers(root, {}, controls)); assert.equal(r.outcome, 'unavailable'); assert.equal(r.diagnostics[0].code, 'unsafe-path'); assert.deepEqual(await fs.readFile(path.join(f.sourceRoot, 'report.txt')), before); assert.deepEqual(await fs.readdir(f.sourceRoot), ['report.txt']); assert.ok((await fs.readdir(path.join(root, 'retained-staging'))).some(name => name.startsWith('.agent-kit-')));
});
test('addition output/input limits, exact envelope, JSON/text redaction parity', async t => {
  const root = await fixture(t); const f = await evidenceFixture(root); const r = await pack(f, providers(root), { 'max-input-bytes': 1 }); assert.equal(r.outcome, 'unavailable'); assert.deepEqual(Object.keys(r).sort(), ['action', 'data', 'diagnostics', 'group', 'outcome', 'provenance', 'version']);
  const safe = { ...r, diagnostics: [{ code: 'synthetic', message: 'token=sentinel-private' }] }; assert.ok(!render(safe).includes('sentinel-private')); assert.ok(!render(safe, { format: 'text' }).includes('sentinel-private'));
});

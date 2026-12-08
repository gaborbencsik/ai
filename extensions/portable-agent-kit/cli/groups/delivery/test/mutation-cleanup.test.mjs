import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { execute } from '../index.mjs';
import { createAdapters, MutationCleanupError } from '../../../common/adapters.mjs';
import { runCLI } from '../../../common/cli.mjs';
import { canonicalJSON, exitFor, render, envelope } from '../../../common/core.mjs';
import { fixture, trusted, context, deliveryOptions, writeOptions, command, put } from '../../workspace/test/fixtures.mjs';
import { cacheAuthority } from '../../workspace/test/cache-provider.mjs';

async function prepared(t) { const f = await fixture(t); const r = await execute({ action: 'prepare', options: deliveryOptions(f), context: context(trusted(f)) }); assert.equal(exitFor(r), 0, canonicalJSON(r)); f.preparedFile = r.data.path; return f; }
function failingRelease(base, shouldFail = () => true) {
  const authority = base.require('authorization'); const calls = [];
  const authorization = { ...authority, async release(arg) { calls.push(arg.request.purpose); await authority.release(arg); if (shouldFail(arg.request)) throw new Error('SENTINEL_RELEASE_SECRET'); } };
  return { adapters: createAdapters({ authorization, gitPublication: base.require('gitPublication') }), calls };
}
const options = f => ({ manifest: f.preparedFile, repo: f.repo, message: 'failed-release fixture', ...writeOptions });
function assertReceipt(f, r) {
  assert.equal(exitFor(r), 2, canonicalJSON(r)); assert.equal(r.data.published, true); assert.equal(r.data.verified, true); assert.equal(r.data.manifest.data.publication.verified, true); assert.equal(r.data.manifest.data.publication.callbackInvocations, 1);
  const request = r.data.manifest.data.commitRequest; assert.equal(command(f.repo, ['rev-parse', 'HEAD']), request.newCommit); assert.equal(command(f.repo, ['show', '-s', '--format=%P', request.newCommit]), f.base); assert.equal(command(f.repo, ['show', '-s', '--format=%T', request.newCommit]), request.expectedTree);
  assert(r.diagnostics.some(d => d.code === 'coordination-release-failed')); assert(!canonicalJSON(r).includes('SENTINEL_RELEASE_SECRET')); assert.equal(r.data.manifest.data.preservation.ignored.complete, true);
}

test('addition: successful CAS plus failed lease release retains complete delivery receipt', async t => {
  const f = await prepared(t); const index = await fs.readFile(path.join(f.repo, '.git/index')); const provider = failingRelease(trusted(f)); const r = await execute({ action: 'commit', options: options(f), context: context(provider.adapters) }); assertReceipt(f, r); assert.deepEqual(provider.calls, ['publication']); assert((await fs.readFile(path.join(f.repo, '.git/index'))).equals(index));
  const persisted = await put(path.join(f.root, 'receipt.json'), r.data.manifest); const verified = await execute({ action: 'verify', options: { manifest: persisted, repo: f.repo }, context: context() }); assert.equal(exitFor(verified), 0, canonicalJSON(verified));
});

test('addition: completed denied publication receipt retains primary diagnostics on release failure', async t => {
  const f = await prepared(t); const provider = failingRelease(trusted(f, { cas: async ({ publish }) => { await publish(); throw new Error('SENTINEL_PRIMARY_SECRET'); } }));
  const r = await execute({ action: 'commit', options: options(f), context: context(provider.adapters) }); assertReceipt(f, r); assert(r.diagnostics.some(d => d.code === 'publication-failed')); assert(!canonicalJSON(r).includes('SENTINEL_PRIMARY_SECRET')); assert.deepEqual(provider.calls, ['publication']);
});

test('addition: thrown primary policy error and release failure preserve primary plus safe cleanup diagnostic', async t => {
  const f = await prepared(t); const provider = failingRelease(trusted(f, { policyChange: { hooks: 'required' } })); const r = await execute({ action: 'commit', options: options(f), context: context(provider.adapters) });
  assert.equal(exitFor(r), 2); assert.equal(r.data, null); assert.equal(r.diagnostics[0].code, 'unavailable-policy'); assert(r.diagnostics.some(d => d.code === 'coordination-release-failed')); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base); assert.deepEqual(provider.calls, ['publication']); assert(!canonicalJSON(r).includes('SENTINEL_RELEASE_SECRET'));
});

for (const scope of ['domain', 'cache', 'both']) test(`addition: failed ${scope} release with optional cache retains committed/readback facts`, async t => {
  const f = await prepared(t); f.cache = path.join(f.root, 'cache'); await fs.mkdir(f.cache);
  const provider = failingRelease(cacheAuthority(f), request => scope === 'both' || (scope === 'cache' ? request.purpose === 'cache' : request.purpose === 'publication'));
  const r = await execute({ action: 'commit', options: { ...options(f), 'cache-root': f.cache }, context: context(provider.adapters) }); assertReceipt(f, r); assert.deepEqual(provider.calls, ['publication', 'cache']);
  assert.equal(r.diagnostics.filter(d => d.code === 'coordination-release-failed').length, scope === 'both' ? 2 : 1); assert.equal(r.data.cache.entries.some(e => e.stored), scope === 'cache');
});

for (const format of ['json', 'text']) test(`addition: failed-release receipt is ${format} rendered, bounded and redacted through real CLI API`, async t => {
  const f = await prepared(t); const provider = failingRelease(trusted(f)); let output = '';
  const exit = await runCLI(['delivery', 'commit', '--manifest', f.preparedFile, '--repo', f.repo, '--message', 'CLI failed release fixture', '--allow-write', '--approval', 'trusted-test', '--format', format], { adapters: provider.adapters, output: value => { output += value; } });
  assert.equal(exit, 2); assert(!output.includes('SENTINEL_RELEASE_SECRET')); assert(Buffer.byteLength(output) <= 65536); if (format === 'json') { const r = JSON.parse(output); assertReceipt(f, r); } else { assert(output.includes('"published":true')); assert(output.includes('coordination-release-failed')); }
  assert.deepEqual(provider.calls, ['publication']);
});

test('addition: provider cleanup payload cannot substitute this groups completed callback receipt', async t => {
  const f = await prepared(t); const base = trusted(f); const authority = base.require('authorization'); const fake = envelope('delivery', 'commit', { data: { published: true, verified: true, untrusted: 'SENTINEL_FAKE_RECEIPT' } });
  const adapters = createAdapters({ authorization: { ...authority, async authenticate() { throw new MutationCleanupError(fake); } }, gitPublication: base.require('gitPublication') }); const r = await execute({ action: 'commit', options: options(f), context: context(adapters) });
  assert.equal(exitFor(r), 2); assert.equal(r.data, null); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), f.base); assert(!canonicalJSON(r).includes('SENTINEL_FAKE_RECEIPT'));
});

test('addition: bounded renderer retains denied outcome for a complete failed-release receipt', async t => {
  const f = await prepared(t); const provider = failingRelease(trusted(f)); const r = await execute({ action: 'commit', options: options(f), context: context(provider.adapters) }); assertReceipt(f, r);
  const text = render(r, { maxBytes: 1024 }); assert(Buffer.byteLength(text) <= 1024); assert(!text.includes('SENTINEL_RELEASE_SECRET')); const reduced = JSON.parse(text); assert.equal(reduced.outcome, 'denied'); assert.equal(reduced.data.truncated, true); assert(reduced.diagnostics.some(d => d.code === 'output-truncated' && d.sha256));
});

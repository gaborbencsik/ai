import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS, opencliDescription } from '../common/commands.mjs';
import { runCLI, loadGroup } from '../common/cli.mjs';
import { canonicalJSON, sha256 } from '../common/core.mjs';
import { createManifest } from '../common/manifests.mjs';
import { validateSchema } from '../common/validation.mjs';
import { fixture, trusted, put, command } from '../groups/workspace/test/fixtures.mjs';
import { bookkeepingFixture, trustedTestAdapters } from '../groups/bookkeeping/test-support.mjs';
import { blobId } from '../groups/workspace/git.mjs';
import { createAdapters } from '../common/adapters.mjs';

const providerSchema = fileURLToPath(new URL('../schemas/provider-contracts.schema.json', import.meta.url));
const argv = (group, action, options) => [group, action, ...Object.entries(options).flatMap(([k, v]) => v === true ? [`--${k}`] : [`--${k}`, String(v)])];
async function invoke(group, action, options, adapters) {
  let text = '';
  const code = await runCLI(argv(group, action, options), { adapters, output: s => { text += s; } });
  return { code, result: JSON.parse(text), text };
}
async function success(group, action, options, adapters) {
  const r = await invoke(group, action, options, adapters);
  assert.equal(r.code, 0, r.text); assert.equal(r.result.group, group); assert.equal(r.result.action, action);
  return r.result;
}

test('integration: all seven real modules load and all 23 actions expose honest help and invalid-input envelopes', async t => {
  const f = await fixture(t); const missing = path.join(f.root, 'absent.json');
  const description = opencliDescription();
  assert.equal(description.command.commands.flatMap(g => g.commands).length, 23);
  for (const [group, actions] of Object.entries(COMMANDS)) {
    assert.equal(typeof await loadGroup(group), 'function');
    for (const [action, spec] of Object.entries(actions)) {
      let text = ''; const code = await runCLI([group, action, '--help'], { output: s => { text += s; } });
      assert.equal(code, 0); assert.deepEqual(JSON.parse(text).data.groups[group][action].required, spec.required);
      const options = Object.fromEntries(spec.required.map(k => [k, k === 'step-index' ? 0 : missing]));
      if (spec.mutation) Object.assign(options, { 'allow-write': true, approval: 'not-authority' });
      const invalid = await invoke(group, action, options);
      assert.equal(invalid.code, 2, invalid.text);
      assert.equal(invalid.result.outcome, 'unavailable');
      assert.equal(invalid.result.group, group); assert.equal(invalid.result.action, action);
      assert.deepEqual(Object.keys(invalid.result).sort(), ['version','group','action','outcome','diagnostics','provenance','data'].sort());
      assert.ok(!description.command.commands.find(g => g.name === group).commands.find(a => a.name === action).description.includes('until its group implementation'));
    }
  }
  await assert.rejects(fs.stat(missing));
});

test('integration: workspace -> delivery -> committed evidence with single-use CAS and readback under lease [synthetic]', async t => {
  const f = await fixture(t, { split: true }); const indexBefore = await fs.readFile(path.join(f.repo, '.git/index'));
  let callbackCount = 0; let policy, proof; let delayedPublish;
  const adapters = trusted(f, { cas: async ({ request, publish }) => {
    delayedPublish = publish; callbackCount++;
    assert.equal(request.expectedOldHead, f.base); assert.equal(request.expectedParent, f.base);
    proof = await publish(); return proof;
  } });
  policy = await adapters.require('gitPublication').validatePolicy({ repo: f.repo, request: {} });
  assert.equal((await validateSchema(policy, providerSchema)).valid, true);
  const write = { 'allow-write': true, approval: 'trusted-test' };
  const created = await success('workspace', 'create', { task:f.taskFile, manifest:f.manifest, 'source-root':f.repo, 'output-root':f.output, ...write }, adapters);
  const workspaceFile = created.data.path ?? path.join(f.output, 'manifest.json');
  await success('workspace', 'verify', { manifest:workspaceFile, 'source-root':f.output });
  await success('workspace', 'diff', { left:workspaceFile, right:workspaceFile });
  const checked = await success('delivery', 'check', { task:f.taskFile, repo:f.repo, base:f.base, candidate:f.candidateFile });
  assert.equal(checked.data.files.length, 2);
  const prepared = await success('delivery', 'prepare', { task:f.taskFile, repo:f.repo, base:f.base, candidate:f.candidateFile, 'output-root':f.prepared, ...write }, adapters);
  const committed = await success('delivery', 'commit', { manifest:prepared.data.path, repo:f.repo, message:'synthetic integrated delivery', ...write }, adapters);
  assert.equal(callbackCount, 1); assert.equal((await validateSchema(proof, providerSchema)).valid, true);
  const head = command(f.repo, ['rev-parse', 'HEAD']);
  await assert.rejects(delayedPublish()); assert.equal(command(f.repo, ['rev-parse', 'HEAD']), head);
  assert.ok((await fs.readFile(path.join(f.repo, '.git/index'))).equals(indexBefore));
  const receipt = await put(path.join(f.root, 'receipt.json'), committed.data.manifest);
  const verified = await success('delivery', 'verify', { manifest:receipt, repo:f.repo });
  assert.equal(verified.data.axes.targetOutcome, null); assert.equal(verified.data.axes.completeDeliverable, 'unproven');
  const artifacts = f.candidate.data.files.map(file => ({ path:file.path, ...file.postimage, role:'code', sourceIdentity:`${head}:${file.path}` }));
  const code = createManifest('code', { sources:artifacts.map(a => ({ identity:a.sourceIdentity, kind:'committed', commit:head, sha256:a.sha256 })), artifacts, data:{ adapter:'committed-code-v1', repo:f.repo, commit:head, references:[], requestedProof:'metadata', prose:'first' } });
  for (const a of artifacts) assert.equal(a.blob, blobId(Buffer.from(command(f.repo, ['show', `${head}:${a.path}`])+'\n')));
  const left = await put(path.join(f.root, 'left-code.json'), code);
  code.data.prose = 'different report is not different code'; const right = await put(path.join(f.root, 'right-code.json'), code);
  await success('evidence', 'compare-code', { left, right });
  assert.equal(await fs.readFile(path.join(f.repo, 'a.txt'), 'utf8'), 'target deliberately dirty\n');
  assert.deepEqual(command(f.repo, ['diff-tree','--no-commit-id','--name-only','-r',f.base,head]).split('\n'), f.task.paths);
});

test('integration: occurrence -> unvalidated proposal -> authoritative DTO validation -> coordinated bookkeeping -> read-only verify [synthetic]', async t => {
  const f = await bookkeepingFixture(t); const adapters = await trustedTestAdapters(f.root);
  const contract = await adapters.require('documents').readSchemas({ input:f.inputPath, catalog:f.catalogPath, snapshots:[] });
  assert.equal((await validateSchema(contract, providerSchema)).valid, true);
  for (const changed of [{...contract, inventedVersion:'1'}, {...contract, schemaArtifacts:[...contract.schemaArtifacts].reverse()}, {...contract, operationRecordPolicy:{storage:'inferred-domain-field'}}]) assert.equal((await validateSchema(changed, providerSchema)).valid, false);
  const occurrences = await success('occurrence', 'resolve', { input:f.inputPath, catalog:f.catalogPath, 'source-root':f.repo, 'scenario-id':f.record.occurrence.scenarioId, 'step-index':f.record.occurrence.stepIndex });
  assert.equal(occurrences.data.targetOutcome ?? null, null);
  const proposed = await success('bookkeeping', 'propose', { input:f.inputPath, catalog:f.catalogPath, proposal:f.intentPath });
  assert.equal(proposed.data.validation.status, 'unvalidated');
  await put(f.proposalPath, proposed.data.proposal);
  const validated = await success('bookkeeping', 'validate', { input:f.inputPath, catalog:f.catalogPath, proposal:f.proposalPath }, adapters);
  assert.equal(validated.data.valid, true);
  // The actual group's provider call returns hash-bound full-document facts; capture its DTO without inventing authority.
  const p = proposed.data.proposal;
  const images = name => p.files.map(file => ({ document:file.document, path:file.path, mode:file.mode, sha256:file[name].sha256, length:file[name].length, bytes:Buffer.from(file[name].text), value:JSON.parse(file[name].text) }));
  const report = await adapters.require('documents').validateDelta({ preimages:images('preimage'), candidates:images('candidate'), intent:p.intent, baselineFindings:[] });
  assert.equal((await validateSchema(report, providerSchema)).valid, true);
  assert.equal((await validateSchema(true, providerSchema)).valid, false);
  assert.equal((await validateSchema({...report, inputHashes:[]}, providerSchema)).valid, false);
  const applied = await success('bookkeeping', 'apply', { input:f.inputPath, catalog:f.catalogPath, proposal:f.proposalPath, 'allow-write':true, approval:'synthetic-approval' }, adapters);
  const receipt = applied.data.receipt; await put(f.receiptPath, receipt);
  const before = await Promise.all([f.inputPath, f.catalogPath].map(file => fs.readFile(file)));
  await success('bookkeeping', 'verify', { input:f.inputPath, catalog:f.catalogPath, manifest:f.receiptPath }, adapters);
  assert.deepEqual(await Promise.all([f.inputPath, f.catalogPath].map(file => fs.readFile(file))), before);
  assert.equal(sha256(before[0]), p.files[0].candidate.sha256); assert.equal(sha256(before[1]), p.files[1].candidate.sha256);
});

test('integration: actual delivery and bookkeeping release failures retain verifiable receipts across common dispatch [synthetic post-review #2]', async t => {
  const f = await fixture(t); const b = await bookkeepingFixture(t);
  const releases = [];
  function failingRelease(base, capabilities, label) {
    const authorization = base.require('authorization');
    return createAdapters({ ...Object.fromEntries(capabilities.map(name => [name, base.require(name)])), authorization: {
      ...authorization, async release(args) { releases.push(`${label}:${args.request.purpose}`); await authorization.release(args); throw Error('PRIVATE_POST_REVIEW_RELEASE_PAYLOAD'); }
    } });
  }
  const deliveryBase = trusted(f);
  const prepared = await success('delivery', 'prepare', { task:f.taskFile, repo:f.repo, base:f.base, candidate:f.candidateFile, 'output-root':f.prepared, 'allow-write':true, approval:'trusted-test' }, deliveryBase);
  const index = await fs.readFile(path.join(f.repo, '.git/index'));
  const committed = await invoke('delivery', 'commit', { manifest:prepared.data.path, repo:f.repo, message:'post-review integration fixture', 'allow-write':true, approval:'trusted-test' }, failingRelease(deliveryBase, ['gitPublication'], 'delivery'));
  assert.equal(committed.code, 2); assert.equal(committed.result.outcome, 'denied');
  assert.equal(committed.result.data.published, true); assert.equal(committed.result.data.verified, true);
  assert.equal(committed.result.data.manifest.data.publication.callbackInvocations, 1);
  assert.equal(committed.result.data.manifest.data.preservation.ignored.complete, true);
  assert.equal(committed.result.diagnostics.filter(d => d.code === 'coordination-release-failed').length, 1);
  const head = command(f.repo, ['rev-parse', 'HEAD']);
  assert.equal(head, committed.result.data.manifest.data.commitRequest.newCommit);
  assert.equal(command(f.repo, ['show', '-s', '--format=%P', head]), f.base);
  const receiptFile = await put(path.join(f.root, 'post-review-delivery.json'), committed.result.data.manifest);
  await success('delivery', 'verify', { manifest:receiptFile, repo:f.repo });
  assert.ok((await fs.readFile(path.join(f.repo, '.git/index'))).equals(index));

  const proposed = await success('bookkeeping', 'propose', { input:b.inputPath, catalog:b.catalogPath, proposal:b.intentPath });
  await put(b.proposalPath, proposed.data.proposal);
  const bookkeepingBase = await trustedTestAdapters(b.root);
  const applied = await invoke('bookkeeping', 'apply', { input:b.inputPath, catalog:b.catalogPath, proposal:b.proposalPath, 'allow-write':true, approval:'synthetic-approval' }, failingRelease(bookkeepingBase, ['documents', 'durability'], 'bookkeeping'));
  assert.equal(applied.code, 2); assert.equal(applied.result.outcome, 'denied');
  assert.equal(applied.result.data.publication, 'completed-per-file-durable-readback');
  assert.equal(applied.result.data.receipt.journal.state, 'completed'); assert.equal(applied.result.data.noOp, false);
  assert.equal(applied.result.diagnostics.filter(d => d.code === 'coordination-release-failed').length, 1);
  await put(b.receiptPath, applied.result.data.receipt);
  const readback = await success('bookkeeping', 'verify', { input:b.inputPath, catalog:b.catalogPath, manifest:b.receiptPath }, bookkeepingBase);
  assert.equal(readback.data.complete, true); assert.equal(readback.data.targetOutcome, null);
  for (const image of proposed.data.proposal.files) assert.equal(sha256(await fs.readFile(image.path)), image.candidate.sha256);
  assert.equal(JSON.parse(await fs.readFile(b.inputPath, 'utf8')).occurrences[0].implementationWork.history.length, 2);
  assert.deepEqual(releases, ['delivery:publication', 'bookkeeping:publication']);
  assert.ok(!committed.text.includes('PRIVATE_POST_REVIEW_RELEASE_PAYLOAD')); assert.ok(!applied.text.includes('PRIVATE_POST_REVIEW_RELEASE_PAYLOAD'));
  assert.equal(command(f.repo, ['rev-parse', 'HEAD']), head); assert.equal(command(b.repo, ['rev-parse', 'HEAD']), b.commit);
});

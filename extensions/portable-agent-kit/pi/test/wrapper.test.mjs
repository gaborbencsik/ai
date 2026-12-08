// Real installed loader + synthetic ExtensionToolContext fixtures. No model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { READONLY, FORBIDDEN, TOOL_NAMES, invocation, prepare, validateResult } from '../policy.mjs';
import { COMMANDS } from '../../cli/common/commands.mjs';
import { canonicalJSON, envelope } from '../../cli/common/core.mjs';
import { syntheticFixture, writeJSON } from '../../cli/groups/occurrence/test-support.mjs';
import { bookkeepingFixture } from '../../cli/groups/bookkeeping/test-support.mjs';
import { fixture as workspaceFixture, command, put } from '../../cli/groups/workspace/test/fixtures.mjs';
import { evidenceFixture, codeFixture } from '../../cli/groups/evidence/test-fixtures.mjs';
import { createManifest } from '../../cli/common/manifests.mjs';
const host = process.env.AGENTKIT_PI_HOST;
if (!host || !path.isAbsolute(host)) throw new Error('Explicit installed Pi host path required: AGENTKIT_PI_HOST');
const { loadExtensions } = await import(pathToFileURL(path.join(host, 'dist/core/extensions/loader.js')));
const kit = fileURLToPath(new URL('../../', import.meta.url));
const root = await fs.mkdtemp('/private/tmp/agentkit-pi-wrapper-');
const loaded = await loadExtensions([path.join(kit, 'index.ts')], root);
assert.deepEqual(loaded.errors, []);
const tools = new Map([...loaded.extensions[0].tools].map(([name, value]) => [name, value.definition]));
const context = cwd => ({ cwd, isProjectTrusted: () => true });
const call = (group, action, options, cwd = root, signal) => tools.get(`agentkit_${group}`).execute('synthetic-call-only', { action, options }, signal, undefined, context(cwd));
const sessionBytes = () => [
  { type: 'session', version: 3, id: 'synthetic-wrapper', timestamp: '2026-01-01T00:00:00.000Z', cwd: root },
  { type: 'message', id: 'a', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'RAW_BODY_NOT_ALLOWED' }], timestamp: 1767225601000 } }
].map(JSON.stringify).join('\n') + '\n';
const input = path.join(root, 'session.jsonl'); await fs.writeFile(input, sessionBytes());
let manifest;
test('real installed loader registers seven unique inactive direct names and 18 exact action schemas', () => {
  assert.deepEqual([...tools.keys()], TOOL_NAMES);
  let actions = 0;
  for (const [group, allowed] of Object.entries(READONLY)) {
    const tool = tools.get(`agentkit_${group}`);
    assert.equal(tool.defaultActive, false); assert.equal(tool.exposure, 'direct'); assert.equal(tool.outputSchema.additionalProperties, false);
    assert.equal(tool.parameters.anyOf.length, allowed.length);
    for (const branch of tool.parameters.anyOf) {
      const action = branch.properties.action.const; assert.ok(allowed.includes(action)); actions++;
      const spec = COMMANDS[group][action]; assert.deepEqual(branch.properties.options.required ?? [], spec.required);
      assert.equal(branch.additionalProperties, false); assert.equal(branch.properties.options.additionalProperties, false);
      for (const key of FORBIDDEN) assert.ok(!Object.hasOwn(branch.properties.options.properties, key));
    }
  }
  assert.equal(actions, 18); assert.equal(loaded.runtime.pendingProviderRegistrations.length, 0); assert.equal(loaded.runtime.mcpServers.list().length, 0);
});
test('installed local Ajv validates all seven parameter unions and output DTO schemas', async () => {
  const { validatorDependencies } = await import('../../cli/common/validation.mjs');
  const { Ajv2020 } = validatorDependencies(); const ajv = new Ajv2020({ strict: true });
  for (const [group, actions] of Object.entries(READONLY)) {
    const tool = tools.get(`agentkit_${group}`); const validate = ajv.compile(tool.parameters); const output = ajv.compile(tool.outputSchema);
    for (const action of actions) {
      const options = Object.fromEntries(COMMANDS[group][action].required.map(k => [k, k === 'step-index' ? 0 : input]));
      assert.equal(validate({ action, options }), true, JSON.stringify(validate.errors));
      for (const key of FORBIDDEN) assert.equal(validate({ action, options: { ...options, [key]: input } }), false);
    }
    assert.equal(output(envelope(group, actions[0])), true); assert.equal(output({ ...envelope(group, actions[0]), bad: true }), false);
  }
});
test('all actions deny all four persistence knobs, unknown keys/actions and wrong JSON option types before execution', async () => {
  for (const [group, actions] of Object.entries(READONLY)) for (const action of actions) {
    const options = Object.fromEntries(COMMANDS[group][action].required.map(k => [k, k === 'step-index' ? 0 : input]));
    for (const forbidden of FORBIDDEN) {
      const result = await call(group, action, { ...options, [forbidden]: forbidden === 'allow-write' ? true : input });
      assert.equal(result.isError, true); assert.ok(['denied', 'unavailable'].includes(result.details.outcome));
    }
    assert.throws(() => invocation(group, { action, options: { ...options, provider: 'invented' } }));
  }
  for (const [group, action] of [['workspace', 'create'], ['evidence', 'pack'], ['delivery', 'prepare'], ['delivery', 'commit'], ['bookkeeping', 'apply']]) assert.equal((await call(group, action, {})).isError, true);
  assert.throws(() => invocation('metrics', { action: 'extract', options: { input, 'max-bytes': '1024' } }));
});
test('missing trust/root authority, outside-root and symlink data fail closed; code entry grants do not grant data', async () => {
  const absent = await tools.get('agentkit_metrics').execute('fixture', { action: 'extract', options: { input } }, undefined, undefined, { cwd: root }); assert.equal(absent.isError, true);
  assert.equal((await call('metrics', 'extract', { input: path.join(kit, 'cli/schemas/common.schema.json') })).isError, true);
  const alias = path.join(root, 'alias'); await fs.symlink(input, alias); assert.equal((await call('metrics', 'extract', { input: alias })).isError, true);
  await assert.rejects(prepare('metrics', { action: 'extract', options: { input } }, '/'));
});
test('actual sandbox metrics extract/summarize/compare: success, bounded parity, redaction, mismatch is not tool error', async () => {
  const extracted = await call('metrics', 'extract', { input }); assert.equal(extracted.isError, false, canonicalJSON(extracted.details));
  assert.equal(canonicalJSON(extracted).includes('RAW_BODY_NOT_ALLOWED'), false);
  assert.deepEqual(extracted.structuredContent, extracted.details); assert.deepEqual(JSON.parse(extracted.content[0].text), extracted.details);
  manifest = path.join(root, 'metrics.json'); await writeJSON(manifest, extracted.details.data.manifest);
  assert.equal((await call('metrics', 'summarize', { manifest })).isError, false);
  assert.equal((await call('metrics', 'compare', { left: manifest, right: manifest })).isError, false);
  const changed = structuredClone(extracted.details.data.manifest); changed.data.definitions.elapsed = 'not-comparable';
  // Reseal the declared projection so this is a completed semantic mismatch.
  const { createHash } = await import('node:crypto'); const { projectionSha256: _hash, ...projection } = changed.data;
  changed.data.projectionSha256 = createHash('sha256').update(canonicalJSON(projection)).digest('hex');
  const right = path.join(root, 'changed.json'); await writeJSON(right, changed);
  const difference = await call('metrics', 'compare', { left: manifest, right }); assert.equal(difference.details.outcome, 'mismatch'); assert.equal(difference.isError, false);
  const text = await call('metrics', 'extract', { input, format: 'text', 'max-bytes': 1024 }); assert.ok(Buffer.byteLength(text.content[0].text) <= 1024); assert.equal(text.details.data.truncated, true);
});
test('occurrence compare and actual sandbox Git resolve/list preserve existing source-proof contract', async t => {
  const f = await syntheticFixture(t);
  const result = await call('occurrence', 'compare', { left: f.inputPath, right: f.inputPath }, f.root); assert.equal(result.isError, false, canonicalJSON(result.details));
  for (const action of ['resolve', 'list']) {
    const options = { input: f.inputPath, catalog: f.catalogPath, 'source-root': f.repo, ...(action === 'resolve' ? { 'scenario-id': 'campaign-list:67', 'step-index': 1 } : {}) };
    const r = await call('occurrence', action, options, f.root); assert.equal(r.isError, false, canonicalJSON(r.details));
  }
});
test('workspace verify/diff and delivery check use confined real Git, never publication', async t => {
  const f = await workspaceFixture(t);
  for (const artifact of f.workspace.artifacts) { const target = path.join(f.output, artifact.path); await put(target, command(f.repo, ['show', `${f.base}:${artifact.path}`]) + '\n'); }
  await put(path.join(f.output, 'manifest.json'), f.workspace);
  for (const [group, action, options] of [
    ['workspace', 'verify', { manifest: f.manifest }], ['workspace', 'diff', { left: f.manifest, right: f.manifest }],
    ['delivery', 'check', { task: f.taskFile, repo: f.repo, base: f.base, candidate: f.candidateFile }]
  ]) { const r = await call(group, action, options, f.root); assert.equal(r.isError, false, canonicalJSON(r.details)); }
});
test('evidence verify is readonly; outside embedded repo, Git alternate routes and include configs denied', async t => {
  const f = await evidenceFixture(root); const file = path.join(f.sourceRoot, 'manifest.json'); await writeJSON(file, f.manifest);
  assert.equal((await call('evidence', 'verify', { manifest: file })).isError, false);
  const codeRoot = path.join(root, 'owned-code'); await fs.mkdir(codeRoot); const code = await codeFixture(codeRoot);
  const codeFile = path.join(codeRoot, 'code.json'); await writeJSON(codeFile, code);
  const comparison = await call('evidence', 'compare-code', { left: codeFile, right: codeFile });
  assert.equal(comparison.isError, false, canonicalJSON(comparison.details)); assert.equal(comparison.details.data.equal, true);
  const workspace = await workspaceFixture(t); const outside = await fs.mkdtemp('/private/tmp/agentkit-pi-denied-'); t.after(() => fs.rm(outside, { recursive: true }));
  const modified = structuredClone(workspace.workspace); modified.data.repo = outside; await writeJSON(workspace.manifest, modified);
  const denied = await call('workspace', 'verify', { manifest: workspace.manifest }, workspace.root); assert.equal(denied.isError, true); assert.ok(denied.details.diagnostics.some(d => d.code === 'wrapper-root-denied'));
  await writeJSON(workspace.manifest, workspace.workspace);
  await fs.mkdir(path.join(workspace.repo, '.git/objects/info'), { recursive: true }); await fs.writeFile(path.join(workspace.repo, '.git/objects/info/alternates'), outside + '\n');
  assert.equal((await call('delivery', 'check', { task: workspace.taskFile, repo: workspace.repo, base: workspace.base, candidate: workspace.candidateFile }, workspace.root)).isError, true);
  await fs.unlink(path.join(workspace.repo, '.git/objects/info/alternates'));
  await fs.appendFile(path.join(workspace.repo, '.git/config'), '\n[include]\npath = ' + outside + '/config\n');
  assert.equal((await call('delivery', 'check', { task: workspace.taskFile, repo: workspace.repo, base: workspace.base, candidate: workspace.candidateFile }, workspace.root)).isError, true);
  const control = path.join(workspace.repo, '.git'); const retainedControl = path.join(workspace.repo, '.git-owned-fixture');
  await fs.rename(control, retainedControl); await fs.writeFile(control, 'gitdir: ' + outside + '\n');
  try {
    const external = await call('delivery', 'check', { task: workspace.taskFile, repo: workspace.repo, base: workspace.base, candidate: workspace.candidateFile }, workspace.root);
    assert.equal(external.isError, true); assert.ok(external.details.diagnostics.some(d => d.code === 'wrapper-git-dir-denied'));
  } finally { await fs.unlink(control); await fs.rename(retainedControl, control); }
});
test('available ancestor Git ignore policy is preserved inside approved data roots, never silently skipped', async t => {
  const owned = await fs.mkdtemp('/private/tmp/agentkit-pi-ignore-'); t.after(() => fs.rm(owned, { recursive: true }));
  command(owned, ['init', '--template=']); await fs.writeFile(path.join(owned, '.gitignore'), 'source/report.txt\n');
  const f = await evidenceFixture(owned); const file = path.join(f.sourceRoot, 'manifest.json'); await writeJSON(file, f.manifest);
  const result = await call('evidence', 'verify', { manifest: file }, owned);
  assert.equal(result.isError, true); assert.ok(result.details.diagnostics.some(d => d.code === 'mutation-denied'), canonicalJSON(result.details));
});
test('bookkeeping propose remains unvalidated; validate/verify without document authority remain unavailable', async t => {
  const f = await bookkeepingFixture(t);
  const proposed = await call('bookkeeping', 'propose', { input: f.inputPath, catalog: f.catalogPath, proposal: f.intentPath }, f.root); assert.equal(proposed.isError, false, canonicalJSON(proposed.details));
  assert.equal(proposed.details.data.validation.status, 'unvalidated'); await writeJSON(f.proposalPath, proposed.details.data.proposal);
  const validation = await call('bookkeeping', 'validate', { input: f.inputPath, catalog: f.catalogPath, proposal: f.proposalPath }, f.root); assert.equal(validation.isError, true);
  const changed = structuredClone(f.intent); changed.publication.root = kit; await writeJSON(f.intentPath, changed);
  const denied = await call('bookkeeping', 'propose', { input: f.inputPath, catalog: f.catalogPath, proposal: f.intentPath }, f.root); assert.equal(denied.isError, true);
});
test('runtime locate rejects indirect outside roots; unsupported captures fail unavailable instead of claiming build proof', async () => {
  const runtime = path.join(root, 'runtime'); await fs.mkdir(runtime); const manifestFile = path.join(runtime, 'runtime.json'); await writeJSON(manifestFile, { unsupported: true });
  for (const action of ['check', 'attest']) { const r = await call('runtime', action, { manifest: manifestFile, 'runtime-root': runtime }); assert.equal(r.isError, true); assert.equal(r.details.outcome, 'unavailable'); }
  const candidates = path.join(root, 'candidates.json'); await writeJSON(candidates, { version: '1.0.0', manifestSha256: '0'.repeat(64), candidates: [{ root: kit, manifest: 'package.json' }] });
  const denied = await call('runtime', 'locate', { input: candidates }); assert.equal(denied.isError, true); assert.ok(denied.details.diagnostics.some(d => d.code === 'wrapper-root-denied'));
});
test('synthetic snapshot seam: concurrent manifest replacement never introduces a new outside root', async () => {
  const { readSnapshot } = await import('../../cli/common/core.mjs');
  const { sealSnapshotHandle } = await import('../snapshots.mjs');
  const file = path.join(root, 'mutable-manifest.json'); await writeJSON(file, { kind: 'workspace', data: { repo: root } });
  const snapshot = await readSnapshot(file); const handle = sealSnapshotHandle(await fs.open(file, 'r'), snapshot);
  try {
    await writeJSON(file, { kind: 'workspace', data: { repo: kit } });
    const buffer = Buffer.alloc(snapshot.length); await handle.read(buffer);
    assert.equal(JSON.parse(buffer.toString()).data.repo, root, 'Only preflight bytes are admitted');
    await assert.rejects(handle.stat({ bigint: true }), e => e.code === 'wrapper-input-changed');
  } finally { await handle.close(); }
});
test('trusted fixed extra-root builder permits only host-selected root, never caller root parameters', async () => {
  const outside = await fs.mkdtemp('/private/tmp/agentkit-pi-fixed-extra-');
  const entry = path.join(root, 'fixed-host-builder.ts'); const extraInput = path.join(outside, 'session.jsonl'); await fs.writeFile(extraInput, sessionBytes());
  await fs.writeFile(entry, `import {createReadonlyExtension} from ${JSON.stringify(path.join(kit, 'index.ts'))}; export default async function(pi) { (await createReadonlyExtension({extraRoots:[${JSON.stringify(outside)}]}))(pi); }`);
  const extra = await loadExtensions([entry], root); assert.deepEqual(extra.errors, []);
  try {
    const tool = extra.extensions[0].tools.get('agentkit_metrics').definition;
    const result = await tool.execute('synthetic-extra-root', { action: 'extract', options: { input: extraInput } }, undefined, undefined, context(root)); assert.equal(result.isError, false, canonicalJSON(result.details));
    assert.equal((await call('metrics', 'extract', { input: extraInput })).isError, true);
    assert.equal((await call('metrics', 'extract', { input, roots: [outside] })).isError, true);
  } finally { extra.runtime.invalidate(); await fs.rm(outside, { recursive: true }); }
});
test('result identity/exit contract validation and pre-aborted calls fail without fake cancellation', async () => {
  assert.throws(() => validateResult(envelope('metrics', 'compare', { outcome: 'mismatch' }), 'metrics', 'compare', 0));
  assert.throws(() => validateResult({ ...envelope('metrics', 'compare'), extra: 'bad' }, 'metrics', 'compare', 0));
  const controller = new AbortController(); controller.abort(); const r = await call('metrics', 'extract', { input }, root, controller.signal); assert.equal(r.isError, true);
});
test.after(async () => { loaded.runtime.invalidate(); await fs.rm(root, { recursive: true }); });

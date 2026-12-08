import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syntheticFixture } from '../groups/occurrence/test-support.mjs';
import { coveragePlanPath } from './build-coverage.mjs';

const cli = fileURLToPath(new URL('../agent-kit', import.meta.url));
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'kit-portability-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function invoke(entry, args, cwd, nodeOptions = []) {
  const result = spawnSync(process.execPath, [...nodeOptions, entry, ...args], { cwd, encoding: 'utf8', timeout: 15000, maxBuffer: 1048576 });
  assert.equal(result.error, undefined); assert.equal(result.stderr, '');
  return { code: result.status, value: JSON.parse(result.stdout) };
}

test('portability: trusted code symlink entry resolves canonically even with Node preserve-symlinks flags', async t => {
  const root = await temporary(t); const link = path.join(root, 'tools');
  await fs.symlink(path.dirname(cli), link);
  const direct = invoke(cli, ['--opencli'], root);
  assert.equal(direct.code, 0);
  for (const flags of [[], ['--preserve-symlinks', '--preserve-symlinks-main']]) {
    assert.deepEqual(invoke(path.join(link, 'agent-kit'), ['--opencli'], root, flags), direct);
  }
});

test('portability: standalone consumer explicit inputs and consumer cwd prove sources, but data symlinks remain denied', async t => {
  const fixture = await syntheticFixture(t); const root = await temporary(t);
  const args = ['occurrence', 'resolve', '--input', fixture.inputPath, '--catalog', fixture.catalogPath, '--scenario-id', 'campaign-list:67', '--step-index', '1'];
  const explicit = invoke(cli, [...args, '--source-root', fixture.repo], root);
  assert.equal(explicit.code, 0);
  assert.deepEqual(invoke(cli, args, fixture.repo), explicit);
  const alias = path.join(root, 'input.json'); await fs.symlink(fixture.inputPath, alias);
  const denied = invoke(cli, ['occurrence', 'compare', '--left', alias, '--right', fixture.inputPath], root);
  assert.equal(denied.code, 2); assert.equal(denied.value.diagnostics[0].code, 'unsafe-path');
});

test('portability: absent declared local dependencies fail closed without ancestor dependency fallback or installation', async t => {
  const root = await temporary(t); const copy = path.join(root, 'package'); await fs.mkdir(copy);
  await fs.copyFile(path.join(packageRoot, 'package.json'), path.join(copy, 'package.json'));
  await fs.cp(path.join(packageRoot, 'cli'), path.join(copy, 'cli'), { recursive: true });
  const result = invoke(path.join(copy, 'cli/agent-kit'), ['--opencli'], root);
  assert.equal(result.code, 2); assert.equal(result.value.diagnostics[0].code, 'unavailable-dependency');
  assert.deepEqual((await fs.readdir(copy)).sort(), ['cli', 'package.json']);
});

test('portability: coverage plan input is explicit and never inferred from implementation root or cwd', () => {
  const imported = spawnSync(process.execPath, ['--input-type=module', '-'], { input: `import ${JSON.stringify(new URL('./build-coverage.mjs', import.meta.url).href)};`, encoding: 'utf8', timeout: 15000 });
  assert.equal(imported.error, undefined); assert.equal(imported.status, 0); assert.equal(imported.stderr, '');
  const original = process.env.AGENT_KIT_PLAN;
  try {
    delete process.env.AGENT_KIT_PLAN; assert.throws(() => coveragePlanPath(), /explicit absolute consumer plan/);
    process.env.AGENT_KIT_PLAN = 'plan.json'; assert.throws(() => coveragePlanPath(), /explicit absolute consumer plan/);
    process.env.AGENT_KIT_PLAN = '/explicit/consumer/plan.json'; assert.equal(coveragePlanPath(), '/explicit/consumer/plan.json');
  } finally { if (original === undefined) delete process.env.AGENT_KIT_PLAN; else process.env.AGENT_KIT_PLAN = original; }
});

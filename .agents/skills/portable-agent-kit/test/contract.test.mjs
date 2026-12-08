// Documentation contracts only: actual registration/schema inspection, never tool execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skill = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
const kit = path.resolve(skill, '../../../extensions/portable-agent-kit');
const host = process.env.AGENTKIT_PI_HOST;
assert.ok(host && path.isAbsolute(host), 'AGENTKIT_PI_HOST must name the actual installed Pi package');
const { parseFrontmatter } = await import(pathToFileURL(path.join(host, 'dist/utils/frontmatter.js')));
const { loadExtensions } = await import(pathToFileURL(path.join(host, 'dist/core/extensions/loader.js')));
const { READONLY, FORBIDDEN, TOOL_NAMES, invocation } = await import(pathToFileURL(path.join(kit, 'pi/policy.mjs')));
const { validatorDependencies } = await import(pathToFileURL(path.join(kit, 'cli/common/validation.mjs')));
const loaded = await loadExtensions([path.join(kit, 'index.ts')], skill);
assert.deepEqual(loaded.errors, []);
const tools = new Map([...loaded.extensions[0].tools].map(([name, value]) => [name, value.definition]));
const docs = new Map(await Promise.all(['SKILL.md', 'references/gates.md', 'references/examples.md'].map(async name => [name, await fs.readFile(path.join(skill, name), 'utf8')])));
const text = docs.get('SKILL.md');
const { frontmatter, body } = parseFrontmatter(text);
const all = [...docs.values()].join('\n');
const exampleText = docs.get('references/examples.md');
const examples = [...exampleText.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
const { Ajv2020 } = validatorDependencies();
const ajv = new Ajv2020({ strict: true });
const validators = new Map([...tools].map(([name, tool]) => [name, ajv.compile(tool.parameters)]));

test('portable frontmatter and routing triggers are explicit, without authority grants', () => {
  assert.equal(frontmatter.name, path.basename(skill));
  assert.match(frontmatter.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(frontmatter.name.length <= 64);
  assert.equal(typeof frontmatter.description, 'string');
  assert.ok(frontmatter.description.length > 0 && frontmatter.description.length <= 1024);
  assert.deepEqual(Object.keys(frontmatter).sort(), ['description', 'name']);
  for (const trigger of ['occurrence/task selection', 'workspace', 'runtime', 'evidence', 'review delivery', 'bookkeeping', 'metrics', 'which agent-kit tool when']) assert.ok(frontmatter.description.includes(trigger), trigger);
  assert.ok(body.startsWith('# Portable agent-kit'));
});

test('decision matrix exactly matches seven actual default-inactive direct tools and eighteen closed actions', () => {
  assert.deepEqual([...tools.keys()], TOOL_NAMES);
  const rows = text.split('\n').filter(line => /^\| .*\| `agentkit_/.test(line));
  const seen = [];
  for (const row of rows) {
    const cells = row.split('|').slice(1, -1).map(cell => cell.trim());
    assert.equal(cells.length, 5, row);
    const name = cells[1].replaceAll('`', ''); const action = cells[2].replaceAll('`', '');
    const tool = tools.get(name); assert.ok(tool, name);
    assert.equal(tool.defaultActive, false); assert.equal(tool.exposure, 'direct');
    assert.ok(tool.parameters.anyOf.some(branch => branch.properties.action.const === action), row);
    for (const cell of cells) assert.ok(cell.length > 0);
    for (const code of ['0 ', '1 ', '2 ']) assert.ok(cells[4].includes(code), row);
    seen.push(`${name}/${action}`);
  }
  const expected = Object.entries(READONLY).flatMap(([group, actions]) => actions.map(action => `agentkit_${group}/${action}`));
  assert.equal(rows.length, 18); assert.equal(new Set(seen).size, 18);
  assert.deepEqual(seen.sort(), expected.sort());
});

test('every prompt example validates against the actual registered action schema and pure read-only policy', () => {
  assert.equal(examples.length, 12);
  assert.deepEqual([...new Set(examples.map(example => example.tool))].sort(), [...TOOL_NAMES].sort());
  for (const example of examples) {
    assert.deepEqual(Object.keys(example).sort(), ['params', 'tool']);
    const validate = validators.get(example.tool); assert.ok(validate, example.tool);
    assert.equal(validate(example.params), true, JSON.stringify(validate.errors));
    assert.equal(invocation(example.tool.slice('agentkit_'.length), example.params).mutation, false);
    for (const key of FORBIDDEN) assert.ok(!Object.hasOwn(example.params.options, key));
    for (const [key, value] of Object.entries(example.params.options)) {
      if (['step-index', 'max-bytes', 'max-input-bytes'].includes(key)) assert.equal(typeof value, 'number');
      if (['input', 'catalog', 'source-root', 'manifest', 'runtime-root', 'task', 'repo', 'candidate', 'proposal', 'left', 'right'].includes(key)) {
        assert.ok(value.startsWith('/private/tmp/')); assert.ok(!value.includes('/../'));
      }
    }
  }
  assert.ok(!exampleText.includes('```sh')); assert.ok(exampleText.includes('not created or asserted to exist'));
});

test('example validation rejects mutators, persistence/provider/root injection and wrong integer types', () => {
  for (const example of examples) {
    const validate = validators.get(example.tool);
    for (const key of [...FORBIDDEN, 'provider', 'module', 'shell', 'extraRoots']) {
      const params = { ...example.params, options: { ...example.params.options, [key]: 'not-authority' } };
      assert.equal(validate(params), false); assert.throws(() => invocation(example.tool.slice(9), params));
    }
    assert.equal(validate({ ...example.params, injected: true }), false);
  }
  for (const [name, action] of [['workspace', 'create'], ['evidence', 'pack'], ['delivery', 'prepare'], ['delivery', 'commit'], ['bookkeeping', 'apply']]) assert.equal(validators.get(`agentkit_${name}`)({ action, options: {} }), false);
  const occurrence = examples[0];
  assert.equal(validators.get(occurrence.tool)({ ...occurrence.params, options: { ...occurrence.params.options, 'step-index': '1' } }), false);
});

test('all local Markdown links resolve to existing canonical files, with bounded references', async () => {
  assert.equal(docs.size, 3);
  for (const [name, content] of docs) for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1]; assert.ok(!/^[a-z]+:/.test(target), 'No remote reference needed');
    assert.ok(!target.includes('*'));
    const resolved = path.resolve(path.dirname(path.join(skill, name)), target.split('#')[0]);
    assert.equal((await fs.stat(resolved)).isFile(), true, `${name}: ${target}`);
  }
  assert.ok(text.includes('`../../../extensions/portable-agent-kit/cli/agent-kit`'));
  assert.equal((await fs.stat(path.join(kit, 'cli/agent-kit'))).isFile(), true);
});

test('skill explicitly preserves authority, stop, result and qualification boundaries', () => {
  for (const phrase of ['not permission', 'actually has Bash/process permission', 'user authorization', 'denied-wrapper CLI bypass', 'owner-approved fixed trusted host-code policy', 'no symlink component', '/private/tmp/', 'first proxy restriction', 'No retry', 'preimage/identity', '51,200 bytes', '15,000ms', 'not a shell exit status', 'not `isError`']) assert.ok(text.includes(phrase), phrase);
  for (const phrase of ['Source byte/commit hashes', 'Helper tests/qualification', 'Native runtime check', 'Callback/readback receipt', 'Full scenario evidence', 'Live acceptance', 'documents.readSchemas', 'documents.validateDelta', 'unqualified', 'unvalidated', 'emptyAdapters', 'Positive delivery-receipt', 'Positive native runtime/build', 'SIGKILL/host death', 'required null measures', 'estimates stay separate']) assert.ok(all.includes(phrase), phrase);
  assert.ok(text.includes('--help') && text.includes('--opencli'));
  assert.ok(!text.includes('allowed-tools:')); assert.ok(!all.includes('```sh'));
});

test('explicit package skill resource resolves outside package to the one canonical directory', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(kit, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.pi.extensions, ['./index.ts']);
  assert.deepEqual(pkg.pi.skills, ['../../.agents/skills/portable-agent-kit']);
  assert.equal(await fs.realpath(path.resolve(kit, pkg.pi.skills[0])), skill);
});

test('consumer exposure is the inspected canonical skill symlink; existing tool/entry links are preserved', async () => {
  const ai = '/Users/I525584/Projects/omnichannel-content/.ai';
  for (const [name, target] of [['skills/portable-agent-kit', skill], ['pi-agent-kit.ts', path.join(kit, 'index.ts')], ['portable-agent-kit', kit], ['tools', path.join(kit, 'cli')]]) {
    assert.equal((await fs.lstat(path.join(ai, name))).isSymbolicLink(), true);
    assert.equal(await fs.readlink(path.join(ai, name)), target);
  }
});

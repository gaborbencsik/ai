// Actual installed CLI, isolated disposable loader fixtures. No model calls or domain actions.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const host = process.env.AGENTKIT_PI_HOST;
assert.ok(host && path.isAbsolute(host), 'Explicit actual installed AGENTKIT_PI_HOST required');
const skill = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
const kit = path.resolve(skill, '../../../extensions/portable-agent-kit');
const { READONLY, TOOL_NAMES } = await import(pathToFileURL(path.join(kit, 'pi/policy.mjs')));
const root = await fs.mkdtemp('/private/tmp/agentkit-skill-loader-');
const ai = '/Users/I525584/Projects/omnichannel-content/.ai';
try {
  await fs.mkdir(path.join(root, 'bin')); await fs.mkdir(path.join(root, 'agent'));
  const pi = path.join(root, 'bin/pi');
  await fs.symlink(path.join(host, 'dist/bundle/cli.js'), pi);
  const env = { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', HOME: root, PI_CODING_AGENT_DIR: path.join(root, 'agent'), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', TERM: 'dumb' };
  const common = ['--agent-dir', path.join(root, 'agent'), '--no-extensions', '-e', path.join(skill, 'test/loader-probe.ts'), '--offline', '--approve', '--no-session', '--no-skills', '--no-context-files', '--no-mcp', '--no-prompt-templates', '--no-themes', '--no-builtin-tools'];
  const cases = [
    { name: 'package-explicit-resource-default-inactive', args: ['-e', kit], active: [] },
    { name: 'package-explicit-resource-two-tool-selection', args: ['-e', kit, '--tools', 'agentkit_occurrence,agentkit_metrics'], active: ['agentkit_occurrence', 'agentkit_metrics'] },
    { name: 'entry-file-plus-canonical-explicit-skill', args: ['-e', path.join(kit, 'index.ts'), '--skill', skill], active: [] },
    { name: 'actual-consumer-links-plus-explicit-skill', args: ['-e', path.join(ai, 'pi-agent-kit.ts'), '--skill', path.join(ai, 'skills/portable-agent-kit')], active: [] }
  ];
  for (const scenario of cases) {
    const args = [...common, ...scenario.args, '-p', '/agentkit-skill-discovery-smoke'];
    const result = spawnSync(pi, args, { cwd: root, env, encoding: 'utf8', timeout: 30000, maxBuffer: 262144 });
    console.log(JSON.stringify({ case: scenario.name, command: [pi, ...args], status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, error: result.error?.code }));
    assert.equal(result.status, 0, 'CLI discovery failed; no automatic retry or fallback');
    assert.equal(result.signal, null);
    const lines = (result.stdout + '\n' + result.stderr).split('\n').filter(line => line.startsWith('AGENTKIT_SKILL_DISCOVERY '));
    assert.equal(lines.length, 1, 'Require a real command result, not exit status alone');
    const record = JSON.parse(lines[0].slice('AGENTKIT_SKILL_DISCOVERY '.length));
    assert.equal(record.trusted, true);
    assert.equal(record.skills.length, 1);
    assert.equal(record.skills[0].name, 'skill:portable-agent-kit');
    assert.ok(record.skills[0].description.includes('which agent-kit tool when'));
    const source = record.skills[0].sourceInfo;
    assert.ok(source?.path && path.isAbsolute(source.path), 'Actual loaded skill source metadata required');
    assert.equal(await fs.realpath(source.path), path.join(skill, 'SKILL.md'));
    assert.deepEqual([...record.active].sort(), [...scenario.active].sort());
    // Pi retains built-in definitions in getAllTools() when inactive by default;
    // this metadata is not callable/model-active permission. A --tools filter
    // narrows the full list, which the selected case verifies independently.
    const builtins = ['read', 'bash', 'powershell', 'edit', 'write', 'grep', 'find', 'ls'];
    const expected = scenario.active.length ? scenario.active : [...TOOL_NAMES, ...builtins];
    assert.deepEqual(record.tools.map(tool => tool.name).sort(), [...expected].sort());
    for (const tool of record.tools.filter(tool => tool.name.startsWith('agentkit_'))) {
      assert.equal(tool.exposure, 'direct');
      assert.deepEqual(tool.actions, READONLY[tool.name.slice('agentkit_'.length)]);
    }
  }
  console.log('PASS actual installed Pi CLI: explicit outside-package skill resource, default-inactive tools, two-name allowlist, entry/canonical and actual consumer-link explicit skill routes; no model/domain call');
} finally {
  // Only this invocation's mkdtemp fixture; no repository or supplied evidence cleanup.
  await fs.rm(root, { recursive: true, force: true });
}

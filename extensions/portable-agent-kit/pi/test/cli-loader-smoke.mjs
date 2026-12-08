import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TOOL_NAMES } from '../policy.mjs';
const host = process.env.AGENTKIT_PI_HOST;
if (!host || !path.isAbsolute(host)) throw new Error('Explicit actual installed host required: AGENTKIT_PI_HOST');
const root = await fs.mkdtemp('/private/tmp/agentkit-pi-loader-');
const kit = fileURLToPath(new URL('../../', import.meta.url));
await fs.mkdir(path.join(root, 'bin')); await fs.mkdir(path.join(root, '.ai')); await fs.mkdir(path.join(root, 'agent'));
// pi is an invocation-only link to the actual 0.5.1-r1 installed CLI, not an SDK fixture.
const pi = path.join(root, 'bin/pi'); await fs.symlink(path.join(host, 'dist/bundle/cli.js'), pi);
await fs.symlink(path.join(kit, 'index.ts'), path.join(root, '.ai/pi-agent-kit.ts'));
const env = { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', HOME: root, PI_CODING_AGENT_DIR: path.join(root, 'agent'), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', TERM: 'dumb' };
const common = ['--agent-dir', path.join(root, 'agent'), '--no-extensions', '-e', path.join(root, '.ai/pi-agent-kit.ts'), '-e', path.join(kit, 'pi/test/loader-probe.ts'), '--offline', '--approve', '--no-session', '--no-skills', '--no-context-files', '--no-mcp', '--no-prompt-templates', '--no-themes', '--no-builtin-tools'];
const captures = [];
for (const selection of [[], ['--tools', 'agentkit_metrics,agentkit_occurrence']]) {
  const args = [...common, ...selection, '-p', '/agentkit-loader-smoke'];
  const result = spawnSync(pi, args, { cwd: root, env, encoding: 'utf8', timeout: 30000, maxBuffer: 262144 });
  captures.push({ command: [pi, ...args], status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, error: result.error?.code });
  await fs.writeFile('/private/tmp/readonly-pi-wrapper-audit/actual-cli-loader.json', JSON.stringify(captures, null, 2), { mode: 0o600 });
  assert.equal(result.status, 0, 'Actual installed Pi CLI failed to load; no model API calls or retries');
  const line = (result.stdout + '\n' + result.stderr).split('\n').find(line => line.startsWith('AGENTKIT_LOADER_SMOKE ')); assert.ok(line, 'Actual CLI probe result missing');
  const record = JSON.parse(line.slice('AGENTKIT_LOADER_SMOKE '.length));
  const expected = selection.length ? ['agentkit_metrics', 'agentkit_occurrence'] : TOOL_NAMES;
  assert.deepEqual([...record.tools.map(t => t.name)].sort(), [...expected].sort());
  assert.deepEqual([...record.active].sort(), selection.length ? [...expected].sort() : []);
  assert.equal(record.trusted, true);
  for (const tool of record.tools) { assert.equal(tool.exposure, 'direct'); assert.ok(tool.parameters.anyOf?.length); }
}
console.log('PASS actual installed Pi CLI -e through canonical consumer link: seven registered/inactive; explicit two-name allowlist exposes only two schemas');
await fs.rm(root, { recursive: true });

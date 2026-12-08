import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandboxProfile, executables, SANDBOX, WORKER } from '../sandbox.mjs';
import { prepare } from '../policy.mjs';

const root = await fs.mkdtemp('/private/tmp/agentkit-pi-sandbox-');
const binaries = executables();
const input = path.join(root, 'session.jsonl');
await fs.writeFile(input, [
  { type: 'session', version: 3, id: 'synthetic-wrapper-only', timestamp: '2026-01-01T00:00:00.000Z', cwd: root },
  { type: 'message', id: 'a', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [], timestamp: 1767225601000 } }
].map(JSON.stringify).join('\n') + '\n');
const request = await prepare('metrics', { action: 'extract', options: { input } }, root);
const profile = sandboxProfile({ ...binaries, roots: request.roots });
await fs.writeFile('/private/tmp/readonly-pi-wrapper-audit/production-profile.sb', profile);
const run = spawnSync(SANDBOX, ['-p', profile, binaries.node, '--no-addons', WORKER, Buffer.from(JSON.stringify({ ...request, git: binaries.git })).toString('base64')], { cwd: root, encoding: 'utf8', timeout: 15000, maxBuffer: 60000 });
await fs.writeFile('/private/tmp/readonly-pi-wrapper-audit/production-node-worker.json', JSON.stringify({ status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr, error: run.error?.message }, null, 2));
assert.equal(run.status, 0, 'Valid production-profile Node worker rejected; STOP sandbox route, no retry/broadening');
assert.equal(JSON.parse(run.stdout).outcome, 'success');
console.log('PASS real macOS production-profile Node worker / synthetic metrics fixture');
console.log(`Evidence fixture: ${root}`);

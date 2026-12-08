// Actual installed execCommand abort semantics, with a stdout readiness observer only.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { sandboxProfile, executables, SANDBOX, KIT_ROOT } from '../sandbox.mjs';
const host = process.env.AGENTKIT_PI_HOST;
if (!host || !path.isAbsolute(host)) throw new Error('Explicit installed Pi host required');
const root = await fs.mkdtemp('/private/tmp/agentkit-pi-abort-'); const binaries = executables();
const profile = sandboxProfile({ ...binaries, roots: [root] }); const helper = path.join(KIT_ROOT, 'pi/test/child-cleanup-probe.mjs');
const controller = new AbortController(); const spawn = cp.spawn; let ready;
// Observe the actual framework's own subprocess stream; do not replace execution,
// timeout, signaling, result decoding or cleanup with a synthetic exec provider.
cp.spawn = (...args) => {
  const child = spawn(...args);
  if (args[0] === SANDBOX && args[1].includes(helper)) {
    let text = ''; child.stdout.on('data', bytes => {
      text += bytes.toString(); const line = text.split('\n').find(line => line.startsWith('READY '));
      if (line && !ready) { ready = JSON.parse(line.slice(6)); controller.abort(); }
    });
  }
  return child;
}; syncBuiltinESMExports();
try {
  const { execCommand } = await import(pathToFileURL(path.join(host, 'dist/core/exec.js')));
  const result = await execCommand(SANDBOX, ['-p', profile, binaries.node, '--no-addons', helper], root, { signal: controller.signal, timeout: 8000, maxBuffer: 8192 });
  await fs.writeFile('/private/tmp/readonly-pi-wrapper-audit/actual-abort.json', JSON.stringify({ ready, result }, null, 2), { mode: 0o600 });
  assert.ok(ready?.pid, 'Stable owned Git readiness handshake required'); assert.equal(result.killed, true);
  const closed = result.stdout.split('\n').find(line => line.startsWith('CLOSED ')); assert.ok(closed, 'Git close event must precede worker terminal result');
  assert.equal(JSON.parse(closed.slice(7)).closed, true);
  assert.throws(() => process.kill(ready.pid, 0), e => e.code === 'ESRCH', 'Exact spawned Git process must no longer exist');
  console.log('PASS actual Pi execCommand abort: owned fixed Git child close + PID disappearance precede worker terminal result');
} finally { cp.spawn = spawn; syncBuiltinESMExports(); await fs.rm(root, { recursive: true }); }

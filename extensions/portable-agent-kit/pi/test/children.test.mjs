import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createChildTracker } from '../children.mjs';
const git = '/Library/Developer/CommandLineTools/usr/bin/git';
test('synthetic child handle: SIGTERM then bounded SIGKILL, close awaited, cleanup idempotent', async () => {
  const child = new EventEmitter(); child.spawnfile = git; child.pid = 123456789; const signals = [];
  child.kill = signal => { signals.push(signal); if (signal === 'SIGKILL') queueMicrotask(() => child.emit('close')); return true; };
  const tracker = createChildTracker(git); tracker.track(child);
  const result = await tracker.terminate(); assert.equal(result.closed, true); assert.equal(tracker.count, 0);
  await tracker.terminate(); assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});
test('synthetic child handle: arbitrary executable is never a tracked capability', () => {
  assert.throws(() => createChildTracker(git).track({ spawnfile: '/bin/sh', pid: 123456789 }), e => e.code === 'wrapper-exec-denied');
});

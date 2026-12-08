// Private fixed-Git child lifecycle; no caller-selectable command or process id.
import { fail } from '../cli/common/core.mjs';
export function createChildTracker(executable) {
  const live = new Set(); const closed = new Map(); let stopping = false; let cleanup;
  function track(child) {
    if (child.spawnfile !== executable) fail('wrapper-exec-denied', 'Only spawned fixed Git handles may be tracked');
    if (!child.pid) return child; // Spawn failures have no live process to terminate.
    live.add(child); let timer;
    const close = new Promise(resolve => child.once('close', () => { clearTimeout(timer); live.delete(child); closed.delete(child); resolve(); })); closed.set(child, close);
    const kill = child.kill.bind(child);
    child.kill = (signal = 'SIGTERM') => {
      const sent = kill(signal);
      if (signal !== 'SIGKILL' && live.has(child) && !timer) timer = setTimeout(() => { if (live.has(child)) kill('SIGKILL'); }, 1000);
      return sent;
    };
    if (stopping) child.kill('SIGTERM');
    return child;
  }
  async function terminate() {
    stopping = true;
    cleanup ??= (async () => {
      for (const child of live) child.kill('SIGTERM');
      // No successful terminal result is admitted until every tracked close event.
      // An external SIGKILL of this Node process can bypass this handler; callers
      // must not claim unconditional descendant cleanup for abrupt process death.
      await Promise.all([...live].map(child => closed.get(child)));
      return { closed: live.size === 0 };
    })();
    return cleanup;
  }
  return { track, terminate, get stopping() { return stopping; }, get count() { return live.size; } };
}

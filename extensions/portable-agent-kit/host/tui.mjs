import { performance } from 'node:perf_hooks';
import { canonicalJSON, fail } from '../cli/common/core.mjs';
import { boundRequest, createHostPolicy } from './policy.mjs';
import { createExclusiveCoordinator } from './lease.mjs';

// This is an explicit trusted-code integration contract, NOT a production
// host attestation implementation. No installed Pi API attests human identity.
// Missing reviewed gateway always denies, even if ctx has mode:tui/hasUI:true.
export async function createTUIAuthorization({ policy: supplied, ctx, signal = ctx?.signal, gateway } = {}) {
  const policy = await createHostPolicy(supplied);
  const coordinator = await createExclusiveCoordinator(policy.lockRoot);
  const tokens = new WeakMap(), leases = new WeakMap();
  const sessionId = ctx?.sessionManager?.getSessionId();
  const started = performance.now();
  const clock = () => performance.now() - started;
  let stopped = false, prompting = false, activePrompt;
  function runnable() { if (stopped || signal?.aborted) fail('host-stopped', 'Cancellation or terminal restriction prohibits further work'); }
  async function host() {
    runnable();
    if (!sessionId || ctx?.mode !== 'tui' || ctx?.hasUI !== true || typeof ctx?.ui?.confirm !== 'function' || ctx.sessionManager.getSessionId() !== sessionId || typeof gateway?.assertHumanTUI !== 'function') fail('host-human-unavailable', 'Reviewed actual-human TUI gateway unavailable; no print/RPC/unverified UI approval');
    // Gateway must check the actual host/session/UI binding and human-controlled
    // terminal, not merely return a JSON flag or trust ctx.hasUI.
    const ui = ctx.ui, confirm = ui.confirm;
    const controller = new AbortController();
    const cancel = () => controller.abort(); signal?.addEventListener('abort', cancel, { once: true });
    let timer;
    try {
      const verified = Promise.resolve(gateway.assertHumanTUI({ ctx, sessionId, signal: controller.signal }));
      const timedOut = new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(false); }, policy.promptTimeoutMs); });
      const cancelled = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(false), { once: true }));
      if (await Promise.race([verified, timedOut, cancelled]) !== true || controller.signal.aborted) fail('host-human-unavailable', 'Host human TUI contract not established');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); controller.abort(); }
    if (ctx.ui !== ui || ctx.ui.confirm !== confirm) fail('host-human-unavailable', 'UI binding changed during gateway verification');
    runnable();
    if (ctx.mode !== 'tui' || ctx.hasUI !== true || ctx.sessionManager.getSessionId() !== sessionId) fail('host-human-unavailable', 'Host context changed during verification');
    return { ui, confirm };
  }
  async function tokenState(approval, request, { acquired = false } = {}) {
    const state = tokens.get(approval); const bound = await boundRequest(request, policy);
    if (!state || state.digest !== bound.digest || state.sessionId !== sessionId || clock() >= state.deadline || state.used !== acquired) fail('host-approval-denied', 'Approval absent, replayed, expired or outside exact request/session');
    await host();
    if (clock() >= state.deadline || state.used !== acquired) fail('host-approval-denied', 'Approval expired or consumed during host verification');
    return state;
  }
  const authorization = Object.freeze({
    version: '1.0.0', identity: 'host-human-tui-contract-v1',
    async authenticate({ locator, request }) {
      if (locator !== 'human-tui') fail('host-approval-denied', 'Only human-tui routing locator supported; locators are never authority');
      await host(); const bound = await boundRequest(request, policy);
      if (prompting) fail('host-prompt-busy', 'Concurrent confirmation refused without queue or retry');
      prompting = true;
      const controller = new AbortController(); activePrompt = controller;
      const cancel = () => controller.abort(); signal?.addEventListener('abort', cancel, { once: true });
      const deadline = clock() + policy.promptTimeoutMs;
      let timeout;
      try {
        const display = canonicalJSON({ sessionId, requestDigest: bound.digest, request: bound.request,
          coordination: { root: policy.lockRoot, file: coordinator.file, createExclusiveRecord: true, fsync: true, ownReleaseOnly: true, staleCleanup: false },
          approvalLifetimeMs: policy.ttlMs }).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
        if (Buffer.byteLength(display) > 32768) fail('host-request-bound', 'Escaped complete prompt exceeds 32 KiB');
        // Escape terminal controls/bidi marks as well as JSON C0 escapes.
        const verified = await host();
        if (controller.signal.aborted) fail('host-approval-denied', 'Prompt cancelled before display');
        const answered = Promise.resolve(verified.confirm.call(verified.ui, 'Confirm exact operation and coordination writes', display, { signal: controller.signal, timeout: policy.promptTimeoutMs }));
        const timedOut = new Promise(resolve => { timeout = setTimeout(() => { controller.abort(); resolve(false); }, policy.promptTimeoutMs); });
        const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(false), { once: true }));
        const confirmed = await Promise.race([answered, timedOut, aborted]);
        if (confirmed !== true || controller.signal.aborted || clock() >= deadline) fail('host-approval-denied', 'Human declined, cancelled, timed out or returned non-boolean confirmation');
        await host();
        // Recheck original mutable input after awaiting the UI, not just our copy.
        if ((await boundRequest(request, policy)).digest !== bound.digest) fail('host-approval-denied', 'Request changed while confirmation was pending');
        runnable();
        if (ctx.mode !== 'tui' || ctx.hasUI !== true || ctx.sessionManager.getSessionId() !== sessionId) fail('host-human-unavailable', 'Host context changed before minting authority');
        const token = Object.freeze(Object.create(null));
        tokens.set(token, { digest: bound.digest, request: bound.request, sessionId, deadline: clock() + policy.ttlMs, used: false });
        return token;
      } finally { clearTimeout(timeout); controller.abort(); signal?.removeEventListener('abort', cancel); prompting = false; activePrompt = undefined; }
    },
    async acquire({ request, approval }) {
      const state = await tokenState(approval, request);
      // Consume BEFORE awaiting exclusive creation. Failed races consume too.
      if (state.used) fail('host-approval-denied', 'Concurrent approval replay refused');
      state.used = true;
      const lease = await coordinator.acquire({ sessionId, digest: state.digest, expiresAt: Date.now() + Math.max(0, state.deadline - clock()) });
      leases.set(lease, { approval, digest: state.digest, request: state.request, releasing: false });
      try { await authorization.assertHeld({ lease, request, approval }); return lease; }
      catch (error) { await coordinator.release(lease); throw error; }
    },
    async assertHeld({ lease, request, approval }) {
      const state = leases.get(lease);
      if (!state || state.releasing || state.approval !== approval) fail('host-lease-lost', 'Foreign or releasing lease or approval');
      const token = await tokenState(approval, request, { acquired: true });
      await coordinator.assertHeld(lease);
      runnable();
      if (state.releasing || !leases.has(lease) || clock() >= token.deadline || ctx.mode !== 'tui' || ctx.hasUI !== true || ctx.sessionManager.getSessionId() !== sessionId) fail('host-lease-lost', 'Lease releasing or host/session/approval expired during lease assertion');
      return true;
    },
    async release({ lease, request }) {
      const state = leases.get(lease);
      // Own cleanup remains possible after expiry, abort, session replacement or
      // proxy stop. No further publication is authorized by cleanup.
      if (!state || state.releasing || canonicalJSON(request) !== canonicalJSON(state.request)) fail('host-release-denied', 'Release request is not the unreleased owned exact request');
      // Claim synchronously here too: duplicate callers must not enter cleanup
      // or delete the first caller's in-flight lease state in their finally.
      state.releasing = true;
      try { await coordinator.release(lease); } finally { leases.delete(lease); }
    }
  });
  return Object.freeze({ authorization, policy,
    async assertLease(lease) {
      const state = leases.get(lease);
      if (!state) fail('host-lease-lost', 'Unknown lease');
      await authorization.assertHeld({ lease, request: state.request, approval: state.approval });
      return state.request;
    },
    stop() { stopped = true; activePrompt?.abort(); },
    acceptRestriction(receipt) {
      if (receipt?.status === 402 || receipt?.code === 'DAILY_CAP_EXCEEDED' || receipt?.restricted === true) { stopped = true; activePrompt?.abort(); }
      return Object.freeze({ stopped, authority: 'unverified', harnessScheduling: 'unavailable' });
    }
  });
}

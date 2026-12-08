import { KitError, exactKeys, fail, canonicalJSON, sha256, canonicalPath, assertWritePath, overlaps } from './core.mjs';

export const ADAPTER_VERSION = '1.0.0';
// Fixed trusted host bindings, not CLI plugin loading or authority inferred from JSON.
// gitPublication.compareAndSwap receives {repo, request, lease, publish}: invoke the
// group-owned single-use publish callback once, await and return its exact CAS proof.
// Delivery settles in-flight publication/readback before the authorization lease releases.
// documents returns the hash-bound DTOs in schemas/provider-contracts.schema.json;
// shape checks never establish normative schema selection or publication authority.
export const CAPABILITIES = Object.freeze({
  authorization: ['authenticate', 'acquire', 'assertHeld', 'release'],
  runtime: ['readManifest', 'verifyBuildReceipt'],
  harness: ['verifyReceipt', 'stopScheduling'],
  resolver: ['resolve'],
  sensitive: ['authorize', 'restrict'],
  gitPublication: ['validatePolicy', 'compareAndSwap', 'reconcile'],
  documents: ['readSchemas', 'validateDelta'],
  durability: ['assertSupported'],
  metrics: ['readEvents'],
  snapshots: ['verifySelection']
});
// Providers are trusted in-process code supplied by the responsible host, never JSON or CLI-loaded modules.
export function createAdapters(providers = {}) {
  exactKeys(providers, [], Object.keys(CAPABILITIES));
  const selected = new Map();
  for (const [name, provider] of Object.entries(providers)) {
    if (!provider || provider.version !== ADAPTER_VERSION || typeof provider.identity !== 'string' || !provider.identity || CAPABILITIES[name].some(method => typeof provider[method] !== 'function')) fail('adapter-contract', 'Unsupported trusted provider contract');
    selected.set(name, provider);
  }
  return Object.freeze({
    require(name) { if (!selected.has(name)) fail('unavailable-adapter', `Required trusted adapter unavailable: ${name}`); return selected.get(name); },
    has(name) { return selected.has(name); },
    identities() { return [...selected].map(([name, p]) => ({ name, version: p.version, identity: p.identity })); }
  });
}
export const emptyAdapters = createAdapters();
export function validateWriteRequest(request) {
  exactKeys(request, ['version', 'operationId', 'operation', 'paths', 'base', 'inputHashes', 'purpose']);
  if (request.version !== ADAPTER_VERSION || !['publication', 'recovery', 'persistence', 'cache'].includes(request.purpose) || typeof request.operationId !== 'string' || !request.operationId || typeof request.operation !== 'string' || !request.operation || typeof request.base !== 'string' || !request.base || !Array.isArray(request.paths) || !request.paths.length || new Set(request.paths).size !== request.paths.length || request.paths.some(p => typeof p !== 'string' || !p) || !Array.isArray(request.inputHashes) || request.inputHashes.some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/.test(h))) fail('approval-request-shape', 'Unsupported operation-bound request');
  return { request, digest: sha256(canonicalJSON(request)) };
}
const releaseDiagnostic = Object.freeze({
  code: 'coordination-release-failed',
  message: 'Coordination release failed; coordination is uncertain; this does not undo actual publication'
});
const secondaryCleanup = new WeakMap();
// Internal receipt transport only: never serialize an arbitrary error or completedResult.
// Callers consume their own callback contract, then use the redacted/bounded renderer.
export class MutationCleanupError extends KitError {
  constructor(completedResult) {
    super(releaseDiagnostic.code, releaseDiagnostic.message, 2);
    this.name = 'MutationCleanupError';
    Object.defineProperty(this, 'completedResult', { value: completedResult, enumerable: false });
    this.diagnostic = releaseDiagnostic;
  }
}
export function mutationCleanupDiagnostic(error) {
  if (error instanceof MutationCleanupError) return releaseDiagnostic;
  return error !== null && (typeof error === 'object' || typeof error === 'function') ? secondaryCleanup.get(error) ?? null : null;
}
// A syntactically valid request is not an approval. Authentication and continuously held coordination are external.
// request.paths must include final AND staging/cleanup scope. Cache and domain
// publication require independent operation/purpose/path/base/hash-bound requests.
export async function withMutation({ options, request, adapters = emptyAdapters, protectedPaths = [], freshCheck, publish }) {
  validateWriteRequest(request);
  if (options['allow-write'] !== true || typeof options.approval !== 'string' || !options.approval) fail('mutation-denied', 'Explicit write flag and external approval locator required');
  const paths = await Promise.all(request.paths.map(p => assertWritePath(p)));
  if (paths.some((p, i) => p !== request.paths[i])) fail('mutation-denied', 'Request paths must already be canonical');
  const protectedRoots = await Promise.all(protectedPaths.map(p => canonicalPath(p, { allowMissing: true })));
  if (paths.some(p => protectedRoots.some(root => overlaps(root, p) || overlaps(p, root)))) fail('mutation-denied', 'Publication overlaps protected input');
  if (typeof freshCheck !== 'function' || typeof publish !== 'function') fail('mutation-denied', 'Fresh validation and publication callbacks required');
  const authority = adapters.require('authorization');
  const approval = await authority.authenticate({ locator: options.approval, request });
  if (!approval) fail('mutation-denied', 'External authority refused request');
  const lease = await authority.acquire({ request, approval });
  if (!lease) fail('mutation-denied', 'Exclusive coordination unavailable');
  let completedResult, primaryError;
  let bodyFailed = false, releaseFailed = false;
  try {
    if (await authority.assertHeld({ lease, request, approval }) !== true) fail('mutation-denied', 'Coordination or approval lost');
    await freshCheck();
    for (const p of paths) await assertWritePath(p);
    if (await authority.assertHeld({ lease, request, approval }) !== true) fail('mutation-denied', 'Coordination or approval lost');
    // Publication must preserve the lease through its final durable readback, including internal replacements.
    completedResult = await publish({ lease, approval, assertHeld: async () => {
      if (await authority.assertHeld({ lease, request, approval }) !== true) fail('recovery-required', 'Coordination lost during publication');
    } });
  } catch (error) {
    bodyFailed = true; primaryError = error;
  } finally {
    // Exactly one release attempt; no raw cleanup exception crosses this boundary.
    try { await authority.release({ lease, request }); } catch { releaseFailed = true; }
  }
  if (bodyFailed) {
    // Keep even frozen primary Errors and primitive thrown values exactly intact.
    if (releaseFailed && primaryError !== null && (typeof primaryError === 'object' || typeof primaryError === 'function')) secondaryCleanup.set(primaryError, releaseDiagnostic);
    throw primaryError;
  }
  if (releaseFailed) throw new MutationCleanupError(completedResult);
  return completedResult;
}
export function restrictionBoundary(adapters = emptyAdapters) {
  let stopped = false;
  return Object.freeze({
    get stopped() { return stopped; },
    assertRunnable() { if (stopped) fail('restriction-stopped', 'Terminal restriction prohibits further scheduling'); },
    async accept(receipt) {
      if (stopped) fail('restriction-stopped', 'Terminal restriction already observed');
      const restricted = receipt?.status === 402 || receipt?.code === 'DAILY_CAP_EXCEEDED' || receipt?.restricted === true;
      if (!restricted) return { stopped: false, authority: 'unverified' };
      stopped = true;
      // Conservatively stop locally even when authentic harness receipt verification is unavailable.
      const harness = adapters.require('harness');
      if (await harness.verifyReceipt(receipt) !== true) fail('unavailable-proof', 'Restriction receipt authority not verified');
      await harness.stopScheduling(receipt);
      return { stopped: true, terminal: true, authority: harness.identity };
    }
  });
}

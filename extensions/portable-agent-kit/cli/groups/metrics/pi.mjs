import { fail, sha256, canonicalJSON, LIMITS, exactKeys } from '../../common/core.mjs';
export const DEFINITIONS = Object.freeze({ elapsed: 'session-envelope-union-ms-v1', usage: 'pi-provider-cache-usage-v1', calls: 'pi-top-level-and-nested-id-v1', cost: 'pi-totalFromProvider-v1' });
export const PROJECTION_POLICY = 'saved-pi-v3-numeric-and-identity-v1';
const TYPES = new Set(['message', 'usage', 'model_change', 'thinking_level_change', 'compaction', 'branch_summary', 'custom', 'custom_message', 'context_edit', 'label', 'session_info']);
const ROLES = new Set(['assistant', 'user', 'system', 'toolResult', 'custom', 'bashExecution', 'branchSummary', 'compactionSummary']);
function identifier(v) { if (typeof v !== 'string' || !v || v.length > 512 || /[\x00-\x20\x7f]/.test(v)) fail('incomplete-source', 'Invalid saved event identity'); return v; }
function label(v) { if (v === undefined) return null; if (typeof v !== 'string' || !v || v.length > 256 || /[\x00-\x1f\x7f]/.test(v)) fail('incomplete-source', 'Invalid saved metric label'); return v; }
function numeric(v, nullable = true) { if ((v === undefined || v === null) && nullable) return null; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) fail('incomplete-source', 'Invalid saved numeric attribution'); return v; }
function stamp(v) { if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v)) fail('incomplete-source', 'Invalid saved ISO timestamp'); const ms = Date.parse(v); if (!Number.isFinite(ms) || ms < 0) fail('incomplete-source', 'Invalid saved ISO timestamp'); return ms; }
export function usageOf(v) {
  if (v === undefined || v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('incomplete-source', 'Invalid saved usage');
  const r = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) r[key] = numeric(v[key], false);
  for (const key of ['cacheWrite1h', 'reasoning', 'imageOutput']) r[key] = numeric(v[key]);
  if (r.cacheWrite1h !== null && r.cacheWrite1h > r.cacheWrite || r.reasoning !== null && r.reasoning > r.output || r.imageOutput !== null && r.imageOutput > r.output) fail('incomplete-source', 'Usage subset exceeds recorded parent');
  if (v.cost !== undefined && v.cost !== null) {
    if (typeof v.cost !== 'object' || Array.isArray(v.cost) || v.cost.totalFromProvider !== undefined && typeof v.cost.totalFromProvider !== 'boolean') fail('incomplete-source', 'Invalid recorded cost origin');
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) numeric(v.cost[key], false);
    numeric(v.cost.total, false);
  }
  r.providerCost = v.cost?.totalFromProvider === true ? v.cost.total : null;
  r.recordedEstimate = v.cost && v.cost.totalFromProvider !== true ? v.cost.total : null;
  return r;
}
function parsePi(snapshot) {
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes); } catch { fail('incomplete-source', 'Saved session is not complete UTF-8'); }
  if (!text.endsWith('\n')) fail('incomplete-source', 'Saved JSONL requires a completed final line');
  const lines = text.slice(0, -1).split('\n'); if (lines.length > LIMITS.files * 10) fail('input-bound', 'Saved event count exceeds bound');
  const parsed = lines.map((line, i) => { try { const v = JSON.parse(line); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); return v; } catch { fail('incomplete-source', `Malformed saved JSONL record at line ${i + 1}`); } });
  const header = parsed.shift();
  if (header.type !== 'session' || header.version !== 3) fail('unsupported-session-version', 'Only installed saved-Pi session version 3 is supported; no migration is performed');
  const sessionId = identifier(header.id); const startMs = stamp(header.timestamp); let endMs = startMs;
  if (header.parentSession !== undefined && (typeof header.parentSession !== 'string' || !header.parentSession)) fail('incomplete-source', 'Invalid saved parent-session locator');
  let ancestryRequired = header.parentSession !== undefined;
  const events = [];
  for (const e of parsed) {
    if (!TYPES.has(e.type)) fail('unsupported-event-type', 'Unsupported saved-Pi event type');
    identifier(e.id); if (e.parentId !== null) identifier(e.parentId);
    const timestampMs = stamp(e.timestamp); if (timestampMs < startMs) ancestryRequired = true; endMs = Math.max(endMs, timestampMs);
    const m = e.type === 'message' ? e.message : null;
    if (m && (!ROLES.has(m.role) || numeric(m.timestamp, false) === null)) fail('incomplete-source', 'Unsupported saved message contract');
    if (e.type === 'message' && !m) fail('incomplete-source', 'Missing saved message');
    const topLevelCalls = []; const nestedCalls = [];
    if (m?.role === 'assistant') {
      if (!Array.isArray(m.content)) fail('incomplete-source', 'Invalid assistant content contract');
      for (const block of m.content) if (block.type === 'toolCall') topLevelCalls.push({ id: identifier(block.id), name: identifier(block.name) });
    }
    if (m?.role === 'toolResult' && m.nestedCalls !== undefined) {
      if (!m.nestedCalls || !Array.isArray(m.nestedCalls.calls) || typeof m.nestedCalls.complete !== 'boolean') fail('incomplete-source', 'Invalid nested-call metadata');
      for (const call of m.nestedCalls.calls) nestedCalls.push({ id: identifier(call.id), name: identifier(call.name), durationMs: numeric(call.durationMs) });
    }
    const relevant = m?.role === 'assistant' || e.type === 'usage' || m?.role === 'toolResult' && Object.hasOwn(m, 'usage') || ['compaction', 'branch_summary'].includes(e.type) && Object.hasOwn(e, 'usage');
    const u = relevant ? usageOf(m?.usage ?? e.usage) : null;
    events.push({ sessionId, id: e.id, parentId: e.parentId, type: e.type, timestampMs, messageTimestampMs: m ? numeric(m.timestamp, false) : null, role: m?.role ?? null, provider: label(m?.provider ?? e.provider), model: label(m?.model ?? e.model ?? e.modelId), usageExpected: relevant, usage: u, responseDurationMs: m?.role === 'assistant' ? numeric(m.durationMs) : null, toolResultCallId: m?.role === 'toolResult' ? identifier(m.toolCallId) : null, toolResultName: m?.role === 'toolResult' ? identifier(m.toolName) : null, topLevelCalls, nestedCalls, nestedComplete: m?.role === 'toolResult' ? m.nestedCalls?.complete ?? null : null });
  }
  const session = { id: sessionId, startMs, endMs, parentReferenceSha256: header.parentSession === undefined ? null : sha256(String(header.parentSession)) };
  const projection = { adapter: PROJECTION_POLICY, definitions: { ...DEFINITIONS }, requiredMeasures: ['elapsedMs', 'eventCount', 'topLevelCallCount', 'nestedCallCount'], sessions: [session], events, coverage: { scope: 'supplied-sessions', complete: true, expectedSessions: 1, observedSessions: 1 }, snapshotSelection: 'unauthenticated' };
  return { projection: { ...projection, projectionSha256: sha256(canonicalJSON(projection)) }, entries: parsed, ancestryRequired };
}
export function readPi(snapshot) {
  const parsed = parsePi(snapshot);
  if (parsed.ancestryRequired) fail('unsupported-session-ancestry', 'Valid saved-Pi v3 fork/copied ancestry requires verified origin interpretation; no events were reattributed');
  return parsed.projection;
}
// Existing trusted metrics.readEvents may verify explicitly authorized ancestor snapshots.
// This DTO binds its origin interpretation to our exact child bytes/allowed projection;
// neither serialized DTO fields nor snapshot-selection approval authenticate ancestry.
export function validateAncestryProjection(snapshot, data) {
  const parsed = parsePi(snapshot);
  if (!parsed.ancestryRequired && data.ancestry === undefined) return;
  const proof = data.ancestry;
  if (!proof) fail('unavailable-ancestry-proof', 'Trusted origin proof is required for valid saved-Pi copied ancestry');
  exactKeys(proof, ['version', 'childSessionId', 'childSha256', 'parentReferenceSha256', 'sources', 'entries']);
  const child = parsed.projection.sessions[0];
  if (proof.version !== '1.0.0' || proof.childSessionId !== child.id || proof.childSha256 !== snapshot.sha256 || proof.parentReferenceSha256 !== child.parentReferenceSha256 || !Array.isArray(proof.sources) || !Array.isArray(proof.entries) || proof.entries.length !== parsed.entries.length || proof.sources.length > LIMITS.files) fail('unavailable-ancestry-proof', 'Ancestry proof does not bind the supplied child snapshot');
  const sources = new Map();
  for (const source of proof.sources) {
    exactKeys(source, ['sessionId', 'sha256', 'length']); identifier(source.sessionId);
    if (sources.has(source.sessionId) || !/^[a-f0-9]{64}$/.test(source.sha256) || !Number.isSafeInteger(source.length) || source.length < 1) fail('unavailable-ancestry-proof', 'Unsupported ancestry source identity');
    sources.set(source.sessionId, source);
  }
  if (sources.get(child.id)?.sha256 !== snapshot.sha256 || sources.get(child.id)?.length !== snapshot.length) fail('unavailable-ancestry-proof', 'Ancestry proof omits the exact child source');
  const projected = new Map();
  for (const event of data.events) { const key = canonicalJSON([event.sessionId, event.id]); if (projected.has(key) && canonicalJSON(projected.get(key)) !== canonicalJSON(event)) fail('unavailable-ancestry-proof', 'Conflicting origin projections'); projected.set(key, event); }
  const seen = new Set(); const rawEntries = new Map(parsed.entries.map((entry, index) => [entry.id, index]));
  for (const origin of proof.entries) {
    exactKeys(origin, ['id', 'originSessionId', 'originParentId', 'originParentSessionId', 'entrySha256']); identifier(origin.id); identifier(origin.originSessionId);
    if (seen.has(origin.id) || !sources.has(origin.originSessionId)) fail('unavailable-ancestry-proof', 'Duplicate or undeclared ancestry origin'); seen.add(origin.id);
    const index = rawEntries.get(origin.id);
    if (index === undefined || sha256(canonicalJSON(parsed.entries[index])) !== origin.entrySha256) fail('unavailable-ancestry-proof', 'Ancestry entry identity differs from child bytes');
    if (origin.originParentId === null ? origin.originParentSessionId !== null : typeof origin.originParentId !== 'string' || !sources.has(origin.originParentSessionId)) fail('unavailable-ancestry-proof', 'Unsupported ancestry parent identity');
    if (origin.originParentId !== null) identifier(origin.originParentId);
    // Native forks recreate labels with retained dates; other pre-header records cannot be new child executions.
    if (parsed.projection.events[index].timestampMs < child.startMs && parsed.entries[index].type !== 'label' && origin.originSessionId === child.id) fail('unavailable-ancestry-proof', 'Copied pre-header execution cannot be assigned to the child');
    const expected = { ...parsed.projection.events[index], sessionId: origin.originSessionId, parentId: origin.originParentId };
    if (origin.originParentId !== null && origin.originParentSessionId !== origin.originSessionId) expected.parentSessionId = origin.originParentSessionId;
    const event = projected.get(canonicalJSON([origin.originSessionId, origin.id]));
    if (!event || canonicalJSON(event) !== canonicalJSON(expected)) fail('unavailable-ancestry-proof', 'Ancestry projection altered recorded facts or omitted explicit origin');
  }
  if (data.events.some(event => !sources.has(event.sessionId)) || data.sessions.some(session => !sources.has(session.id))) fail('unavailable-ancestry-proof', 'Projection includes undeclared ancestry sources');
}

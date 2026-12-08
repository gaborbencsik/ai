import { fileURLToPath } from 'node:url';
import { readJSON, readSnapshot, canonicalJSON, sha256, fail, envelope, redact } from '../../common/core.mjs';
import { createManifest, validateManifest } from '../../common/manifests.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { invocation, resultOf, readOptions, readTrackedJSON, proof, schemaCheck, publishDirectory, unchanged } from '../evidence/io.mjs';
import { readPi, validateAncestryProjection, DEFINITIONS, PROJECTION_POLICY } from './pi.mjs';
export const apiVersion = '1.0.0';
const schema = fileURLToPath(new URL('./metrics.schema.json', import.meta.url));
const hashProjection = data => { const { projectionSha256: _hash, ...rest } = data; return sha256(canonicalJSON(rest)); };
async function checkedData(data, snapshot, options, adapters) {
  const checked = await schemaCheck(data, schema, { options, adapters, inputHashes: [snapshot.sha256, sha256(canonicalJSON(data))], configuration: { group: 'metrics', projection: PROJECTION_POLICY }, protectedPaths: [snapshot.path, ...(options.left ? [options.left] : []), ...(options.right ? [options.right] : []), ...(options['output-root'] ? [options['output-root']] : [])] });
  if (!checked.valid) fail('input-shape', 'Unsupported metrics projection');
  if (data.projectionSha256 !== hashProjection(data)) fail('projection-mismatch', 'Metrics projection hash differs', 1);
  return checked;
}
async function load(file, options, adapters, track = () => {}) {
  const snapshot = await readTrackedJSON(file, readOptions(options), track); const manifest = snapshot.value;
  const common = await validateManifest(manifest, { kind: 'metrics' });
  if (!common.valid) fail('input-shape', 'Unsupported metrics manifest');
  if (manifest.artifacts.length || !manifest.sources.length) fail('input-shape', 'Metrics requires source snapshots and no raw payload artifacts');
  await checkedData(manifest.data, snapshot, options, adapters); return { snapshot, manifest };
}
export function intervalUnion(intervals) {
  let total = 0; let start = null; let end = null;
  for (const r of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (!Number.isFinite(r[0]) || !Number.isFinite(r[1]) || r[1] < r[0]) fail('input-shape', 'Invalid measured interval');
    if (start === null) { [start, end] = r; } else if (r[0] <= end) end = Math.max(end, r[1]); else { total += end - start; [start, end] = r; }
  }
  return total + (start === null ? 0 : end - start);
}
export function summarizeData(data, axes) {
  const diagnostics = []; const sessions = new Map(); const events = new Map(); const top = new Map(); const nested = new Map();
  const identityKey = (sessionId, id) => canonicalJSON([sessionId, id]);
  function unique(map, key, value, code) {
    if (map.has(key) && canonicalJSON(map.get(key)) !== canonicalJSON(value)) diagnostics.push({ code, id: key }); else map.set(key, value);
  }
  for (const session of data.sessions) unique(sessions, session.id, session, 'conflicting-session-id');
  for (const event of data.events) unique(events, identityKey(event.sessionId, event.id), event, 'conflicting-event-id');
  for (const [key, definition] of Object.entries(DEFINITIONS)) if (data.definitions[key] !== definition) diagnostics.push({ code: 'noncomparable-definition', measure: key });
  if (sessions.size !== data.coverage.observedSessions || data.coverage.complete && data.coverage.expectedSessions !== sessions.size) diagnostics.push({ code: 'coverage-mismatch' });
  for (const s of sessions.values()) if (s.endMs < s.startMs) diagnostics.push({ code: 'invalid-session-interval', id: s.id });
  for (const event of events.values()) {
    const session = sessions.get(event.sessionId);
    if (!session || event.timestampMs < session.startMs || event.timestampMs > session.endMs) diagnostics.push({ code: 'event-session-mismatch', id: event.id });
    if (event.parentId !== null && !events.has(identityKey(event.parentSessionId ?? event.sessionId, event.parentId))) diagnostics.push({ code: 'event-parent-unavailable', id: event.id });
    for (const call of event.topLevelCalls) unique(top, identityKey(event.sessionId, call.id), call, 'conflicting-top-level-call');
    for (const call of event.nestedCalls) unique(nested, identityKey(event.sessionId, call.id), call, 'conflicting-nested-call');
    if (event.usage) {
      const u = event.usage;
      if (u.cacheWrite1h !== null && u.cacheWrite1h > u.cacheWrite || u.reasoning !== null && u.reasoning > u.output || u.imageOutput !== null && u.imageOutput > u.output) diagnostics.push({ code: 'usage-subset-mismatch', id: event.id });
    }
  }
  if (diagnostics.length) return { diagnostics, summary: null };
  const uniqueEvents = [...events.values()]; const relevant = uniqueEvents.filter(e => e.usageExpected);
  const usage = relevant.map(e => e.usage); const known = usage.filter(u => u !== null);
  const total = key => usage.length && usage.every(u => u !== null && u[key] !== null) ? usage.reduce((n, u) => n + u[key], 0) : null;
  const knownTotals = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens', 'providerCost', 'recordedEstimate'].map(key => [key, known.some(u => u[key] !== null) ? known.reduce((n, u) => n + (u[key] ?? 0), 0) : null]));
  const usageTotals = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens', 'providerCost', 'recordedEstimate'].map(key => [key, total(key)]));
  const attribution = [...new Set(relevant.map(e => canonicalJSON({ provider: e.provider, model: e.model })))].map(k => {
    const identity = JSON.parse(k); const selected = relevant.filter(e => e.provider === identity.provider && e.model === identity.model);
    return { ...identity, eventCount: selected.length, knownUsageCount: selected.filter(e => e.usage).length };
  });
  return { diagnostics, summary: { definitions: data.definitions, coverage: data.coverage, sessionCount: sessions.size, eventCount: events.size, duplicateEventCount: data.events.length - events.size, topLevelCallCount: top.size, nestedCallCount: uniqueEvents.some(e => e.role === 'toolResult' && e.nestedComplete !== true) ? null : nested.size, knownNestedCallCount: nested.size, elapsedMs: intervalUnion([...sessions.values()].map(s => [s.startMs, s.endMs])), activeDurationMs: null, usageTotals, knownPartialTotals: knownTotals, missing: { usage: usage.filter(u => u === null).length, providerCost: usage.filter(u => u === null || u.providerCost === null).length, recordedEstimate: usage.filter(u => u === null || u.recordedEstimate === null).length, nestedMetadata: uniqueEvents.filter(e => e.role === 'toolResult' && e.nestedComplete !== true).length }, attribution, axes, snapshotSelection: data.snapshotSelection, caveats: ['Elapsed session envelope is not active duration.', 'Nested calls are separate from top-level calls.', 'Token totals preserve provider/cache semantics and are not unique text.', 'Recorded estimates are not provider billing.', 'Supplied coverage is not a complete ten-commit cohort.', 'No causal model-quality or product conclusion.'] } };
}
export async function execute({ action, options, context }) {
  return resultOf('metrics', action, async track => {
    options = invocation('metrics', action, options, context); const adapters = context.adapters ?? emptyAdapters;
    if (action === 'extract') {
      const snapshot = await readSnapshot(options.input, readOptions(options)); track(snapshot);
      let data = adapters.has('metrics') ? await adapters.require('metrics').readEvents({ snapshot, projectionPolicy: PROJECTION_POLICY }) : readPi(snapshot);
      if (adapters.has('metrics')) validateAncestryProjection(snapshot, data);
      // Projected labels/ids are defense-in-depth redacted; no raw message/arguments/results are admitted by the schema.
      data = redact(data);
      data.snapshotSelection = 'unauthenticated';
      if (adapters.has('snapshots') && await adapters.require('snapshots').verifySelection({ sourceIdentities: [{ sha256: snapshot.sha256, length: snapshot.length }], projectionPolicy: PROJECTION_POLICY }) === true) data.snapshotSelection = 'verified-by-trusted-provider';
      data.projectionSha256 = hashProjection(data);
      await checkedData(data, snapshot, options, adapters);
      const sources = [{ identity: 'supplied-session', sha256: snapshot.sha256, kind: 'snapshot', projectionSha256: data.projectionSha256 }, ...(data.ancestry?.sources.filter(source => source.sessionId !== data.ancestry.childSessionId).map(source => ({ identity: `ancestry-source:${source.sessionId}`, sha256: source.sha256, kind: 'snapshot' })) ?? [])];
      const manifest = createManifest('metrics', { sources, data });
      const checked = summarizeData(data, manifest.axes);
      if (checked.diagnostics.length) return envelope('metrics', action, { outcome: 'mismatch', diagnostics: checked.diagnostics, provenance: [proof(snapshot)], data: { complete: false } });
      let publication = null;
      if (options['output-root']) publication = await publishDirectory({ group: 'metrics', action, options, adapters, sources: [snapshot], protectedPaths: [snapshot.path], files: [{ path: 'metrics.json', bytes: Buffer.from(canonicalJSON(manifest) + '\n'), mode: '100644' }], base: snapshot.sha256, freshCheck: () => unchanged([snapshot], options) });
      return envelope('metrics', action, { provenance: [proof(snapshot), { projectionSha256: data.projectionSha256, length: Buffer.byteLength(canonicalJSON(data)) }], data: { manifest, summary: checked.summary, publication } });
    }
    if (action === 'summarize') {
      const r = await load(options.manifest, options, adapters, track); const checked = summarizeData(r.manifest.data, r.manifest.axes);
      return envelope('metrics', action, { outcome: checked.diagnostics.length ? 'mismatch' : 'success', diagnostics: checked.diagnostics, provenance: [proof(r.snapshot)], data: checked.summary });
    }
    const left = await load(options.left, options, adapters, track); const right = await load(options.right, options, adapters, track);
    const a = summarizeData(left.manifest.data, left.manifest.axes); const b = summarizeData(right.manifest.data, right.manifest.axes);
    const diagnostics = [...a.diagnostics, ...b.diagnostics];
    if (canonicalJSON(left.manifest.data.coverage) !== canonicalJSON(right.manifest.data.coverage)) diagnostics.push({ code: 'noncomparable-coverage' });
    if (!a.summary || !b.summary || diagnostics.length) return envelope('metrics', action, { outcome: 'mismatch', diagnostics, provenance: [proof(left.snapshot), proof(right.snapshot)], data: { comparable: false, deltas: null } });
    const deltas = {}; let different = false;
    const required = [...new Set([...(left.manifest.data.requiredMeasures ?? ['elapsedMs', 'eventCount', 'topLevelCallCount', 'nestedCallCount']), ...(right.manifest.data.requiredMeasures ?? ['elapsedMs', 'eventCount', 'topLevelCallCount', 'nestedCallCount'])])];
    const valueAt = (summary, measure) => measure.startsWith('usage.') ? summary.usageTotals[measure.slice(6)] : summary[measure];
    const unknowns = [];
    for (const measure of required) {
      if (valueAt(a.summary, measure) === null || valueAt(b.summary, measure) === null) { unknowns.push(measure); diagnostics.push({ code: 'noncomparable-required-measure', measure }); }
    }
    for (const key of ['elapsedMs', 'eventCount', 'topLevelCallCount', 'nestedCallCount']) { deltas[key] = a.summary[key] === null || b.summary[key] === null ? null : b.summary[key] - a.summary[key]; if (deltas[key] !== null && deltas[key] !== 0) different = true; }
    deltas.usage = {};
    for (const key of Object.keys(a.summary.usageTotals)) {
      const x = a.summary.usageTotals[key]; const y = b.summary.usageTotals[key];
      deltas.usage[key] = x === null || y === null ? null : y - x;
      if (deltas.usage[key] !== null && deltas.usage[key] !== 0) different = true;
    }
    return envelope('metrics', action, { outcome: different || diagnostics.length ? 'mismatch' : 'success', diagnostics, provenance: [proof(left.snapshot), proof(right.snapshot)], data: { comparable: !diagnostics.length, equal: !different && !diagnostics.length, comparedMeasures: { required, optional: Object.keys(a.summary.usageTotals).map(key => `usage.${key}`).filter(key => !required.includes(key)) }, unknowns, deltas, coverage: a.summary.coverage, leftAxes: a.summary.axes, rightAxes: b.summary.axes, caveats: a.summary.caveats } });
  });
}

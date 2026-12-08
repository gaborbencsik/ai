import { canonicalJSON, exactKeys, fail } from '../../common/core.mjs';

export function pointerParts(pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || /~(?![01])/.test(pointer)) fail('input-shape', 'Nonroot RFC 6901 pointer required');
  const parts = pointer.slice(1).split('/').map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (parts.some(s => ['__proto__', 'prototype', 'constructor'].includes(s))) fail('input-shape', 'Unsafe JSON member');
  return parts;
}
export function at(value, pointer) {
  let current = value;
  for (const part of pointerParts(pointer)) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part) || (Array.isArray(current) && !/^(0|[1-9][0-9]*)$/.test(part))) fail('missing-pointer', 'Exact JSON pointer is absent');
    current = current[part];
  }
  return current;
}
// A syntax-only parser records source spans so unrelated JSON text is untouched.
// JSON.parse is still used for full UTF-8/JSON validation by the caller.
function spans(text) {
  const locations = new Map(); let i = 0;
  const white = () => { while (/\s/.test(text[i] ?? '') && i < text.length) i++; };
  const string = () => { const start = i++; while (i < text.length) { if (text[i] === '\\') i += 2; else if (text[i++] === '"') return text.slice(start, i); } fail('invalid-json', 'Unterminated JSON string'); };
  const visit = p => {
    white(); const start = i;
    if (text[i] === '{') {
      i++; white(); const seen = new Set();
      while (text[i] !== '}') {
        const key = JSON.parse(string()); if (seen.has(key)) fail('invalid-json', 'Duplicate JSON keys are unsupported'); seen.add(key);
        white(); if (text[i++] !== ':') fail('invalid-json', 'Invalid JSON object');
        visit(`${p}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`); white();
        if (text[i] === '}') break; if (text[i++] !== ',') fail('invalid-json', 'Invalid JSON object delimiter'); white();
      }
      i++;
    } else if (text[i] === '[') {
      i++; white(); let n = 0;
      while (text[i] !== ']') { visit(`${p}/${n++}`); white(); if (text[i] === ']') break; if (text[i++] !== ',') fail('invalid-json', 'Invalid JSON array delimiter'); white(); }
      i++;
    } else if (text[i] === '"') string();
    else { while (i < text.length && !/[\s,}\]]/.test(text[i])) i++; }
    if (i === start) fail('invalid-json', 'Invalid JSON value');
    locations.set(p, { start, end: i });
  };
  visit(''); white(); if (i !== text.length) fail('invalid-json', 'Trailing JSON text'); return locations;
}
export function applyDeltas(originalText, deltas) {
  const value = JSON.parse(originalText); const locations = spans(originalText); const edits = [];
  for (const d of deltas) {
    exactKeys(d, ['document', 'pointer', 'operation', 'before', 'value']);
    pointerParts(d.pointer);
    if (!['input', 'catalog'].includes(d.document) || !['replace', 'append'].includes(d.operation)) fail('input-shape', 'Unsupported minimal delta');
    const before = at(value, d.pointer); if (canonicalJSON(before) !== canonicalJSON(d.before)) fail('preimage-mismatch', 'Delta before value differs from exact preimage');
    const span = locations.get(d.pointer); if (!span) fail('missing-pointer', 'Exact source span is absent');
    if (edits.some(e => span.start < e.end && e.start < span.end)) fail('input-shape', 'Overlapping deltas are unsupported');
    let replacement = JSON.stringify(JSON.parse(canonicalJSON(d.value)), null, 2);
    if (d.operation === 'append') {
      if (!Array.isArray(before)) fail('input-shape', 'Append requires existing history array');
      replacement = originalText.slice(span.start, span.end - 1) + (before.length ? ',' : '') + replacement + ']';
    }
    edits.push({ ...span, replacement });
  }
  let result = originalText;
  for (const e of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, e.start) + e.replacement + result.slice(e.end);
  JSON.parse(result); return result;
}
export function preservedNulls(before, after, pointer = '') {
  if (before === null) return after === null ? [] : [{ code: 'null-outcome-rewrite', pointer }];
  if (!before || typeof before !== 'object') return [];
  const findings = [];
  for (const [key, value] of Object.entries(before)) {
    const p = `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    if (!after || typeof after !== 'object' || !Object.hasOwn(after, key)) findings.push({ code: 'preserved-pointer-deleted', pointer: p });
    else findings.push(...preservedNulls(value, after[key], p));
  }
  return findings;
}

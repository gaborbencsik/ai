import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';

export const VERSION = '1.0.0';
export const LIMITS = Object.freeze({ inputBytes: 16 * 1024 * 1024, outputBytes: 65536, maxOutputBytes: 1024 * 1024, files: 10000 });
export class KitError extends Error {
  constructor(code, message, exitCode = 2) { super(message); this.name = 'KitError'; this.code = code; this.exitCode = exitCode; }
}
export function fail(code, message, exitCode = 2) { throw new KitError(code, message, exitCode); }
export function exactKeys(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('input-shape', 'Expected an object');
  if (required.some(k => !Object.hasOwn(value, k)) || Object.keys(value).some(k => ![...required, ...optional].includes(k))) fail('input-shape', 'Missing or unsupported object fields');
  return value;
}
export function positiveInteger(value, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(value))) fail('invalid-integer', 'Expected a decimal integer');
  const n = Number(value); if (!Number.isSafeInteger(n) || n < min || n > max) fail('invalid-integer', 'Integer outside supported bounds'); return n;
}
export function canonicalJSON(value) {
  const visit = v => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (Array.isArray(v)) return v.map(visit);
    if (v && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.keys(v).sort().map(k => [k, visit(v[k])]));
    fail('input-shape', 'Only finite JSON values are supported');
  };
  return JSON.stringify(visit(value));
}
export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
export function memberPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || path.posix.isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..')) fail('unsafe-path', 'Unsafe relative member');
  return value;
}
export function overlaps(a, b) { const rel = path.relative(a, b); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)); }
export async function canonicalPath(value, { allowMissing = false } = {}) {
  if (typeof value !== 'string' || !value || value.includes('\0')) fail('unsafe-path', 'Invalid path');
  const target = path.resolve(value); let current = path.parse(target).root;
  const parts = target.slice(current.length).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let stat; try { stat = await fs.lstat(current); } catch (e) {
      if (e.code === 'ENOENT' && allowMissing) return target;
      fail('unreadable-input', 'Path is unavailable');
    }
    if (stat.isSymbolicLink()) fail('unsafe-path', 'Symlink components are not supported');
    if (i < parts.length - 1 && !stat.isDirectory()) fail('unsafe-path', 'Parent is not a directory');
  }
  if (await fs.realpath(target) !== target) fail('unsafe-path', 'Canonical path changed');
  return target;
}
export async function assertWritePath(value) {
  const target = await canonicalPath(value, { allowMissing: true });
  if (target.split(path.sep).some(p => ['.git', '.hg', '.svn'].includes(p))) fail('unsafe-path', 'Repository control paths are protected');
  try { const stat = await fs.lstat(target); if (stat.isFile() && stat.nlink > 1) fail('unsafe-path', 'Hardlinked write target is not supported'); }
  catch (e) { if (e instanceof KitError) throw e; if (e.code !== 'ENOENT') fail('unsafe-path', 'Cannot inspect write target'); }
  return target;
}
export async function confinedPath(root, member, options = {}) {
  const base = await canonicalPath(root); const target = path.join(base, memberPath(member));
  if (!overlaps(base, target)) fail('unsafe-path', 'Member escapes root');
  return canonicalPath(target, options);
}
const identity = s => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
export async function readSnapshot(file, { maxBytes = LIMITS.inputBytes, rejectHardlinks = false } = {}) {
  positiveInteger(maxBytes); const canonical = await canonicalPath(file);
  let handle;
  try {
    handle = await fs.open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || (rejectHardlinks && before.nlink > 1n)) fail('unsafe-input', 'Expected an unaliased regular file');
    if (before.size > BigInt(maxBytes)) fail('input-bound', 'Input exceeds byte limit');
    const chunks = []; let length = 0;
    for (;;) { const buffer = Buffer.alloc(Math.min(65536, maxBytes - length + 1)); const { bytesRead } = await handle.read(buffer); if (!bytesRead) break; length += bytesRead; if (length > maxBytes) fail('input-bound', 'Input exceeds byte limit'); chunks.push(buffer.subarray(0, bytesRead)); }
    const after = await handle.stat({ bigint: true });
    const live = await fs.lstat(canonical, { bigint: true });
    await canonicalPath(canonical);
    if (identity(before) !== identity(after) || identity(after) !== identity(live)) fail('input-changed', 'Input changed during read');
    const bytes = Buffer.concat(chunks); return { bytes, path: canonical, sha256: sha256(bytes), length, mode: Number(before.mode & 0o777n), identity: identity(after) };
  } catch (e) { if (e instanceof KitError) throw e; fail('unreadable-input', 'Cannot safely read input'); }
  finally { await handle?.close(); }
}
export async function readJSON(file, options) {
  const snapshot = await readSnapshot(file, options); let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes)); } catch { fail('invalid-json', 'Input is not valid UTF-8 JSON'); }
  return { ...snapshot, value };
}
export async function hashFile(file, options) {
  const { bytes: _bytes, ...proof } = await readSnapshot(file, options); return proof;
}
export function redact(value, secrets = []) {
  const clean = s => {
    let result = s.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[REDACTED]')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.\-]+/gi, '[REDACTED]')
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]')
      .replace(/((?:token|password|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
      .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, 'https://[REDACTED]@');
    for (const secret of secrets.filter(s => typeof s === 'string' && s.length)) result = result.split(secret).join('[REDACTED]'); return result;
  };
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(v => redact(v, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), /^(?:password|secret|token|credentials|authorization|api[_-]?key)$/i.test(k) ? '[REDACTED]' : redact(v, secrets)]));
  return value;
}
export function envelope(group, action, { outcome = 'success', diagnostics = [], provenance = [], data = null } = {}) {
  if (!['success', 'mismatch', 'unavailable', 'denied'].includes(outcome)) fail('invalid-result', 'Unsupported outcome');
  return { version: VERSION, group, action, outcome, diagnostics, provenance, data };
}
export function exitFor(result) { return ({ success: 0, mismatch: 1, unavailable: 2, denied: 2 })[result.outcome] ?? 2; }
export function render(result, { format = 'json', maxBytes = LIMITS.outputBytes, secrets = [] } = {}) {
  positiveInteger(maxBytes, { min: 1024, max: LIMITS.maxOutputBytes });
  if (!['json', 'text'].includes(format)) fail('invalid-format', 'Supported formats are json and text');
  const safe = redact(result, secrets); const original = canonicalJSON(safe);
  const serialize = value => format === 'json' ? `${canonicalJSON(value)}\n` : Object.entries(value).map(([key, v]) => `${key}: ${canonicalJSON(v)}`).join('\n') + '\n';
  let output = serialize(safe);
  if (Buffer.byteLength(output) > maxBytes) {
    const bounded = envelope(safe.group, safe.action, { outcome: safe.outcome, diagnostics: [{ code: 'output-truncated', originalLength: Buffer.byteLength(original), sha256: sha256(original) }], data: { truncated: true } });
    output = serialize(bounded);
    if (Buffer.byteLength(output) > maxBytes) fail('output-bound', 'Envelope identity exceeds output bound');
  }
  return output;
}

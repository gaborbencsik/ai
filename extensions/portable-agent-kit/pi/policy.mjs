import path from 'node:path';
import { COMMANDS, COMMON_OPTIONS, parseInvocation } from '../cli/common/commands.mjs';
import { canonicalPath, exactKeys, fail, overlaps, envelope, VERSION, exitFor, canonicalJSON } from '../cli/common/core.mjs';

export const READONLY = Object.freeze(Object.fromEntries(Object.entries({ occurrence: ['resolve', 'list', 'compare'], workspace: ['verify', 'diff'], runtime: ['check', 'locate', 'attest'], evidence: ['verify', 'compare-code'], delivery: ['check', 'verify'], bookkeeping: ['propose', 'validate', 'verify'], metrics: ['extract', 'summarize', 'compare'] }).map(([group, actions]) => [group, Object.freeze(actions)])));
export const FORBIDDEN = Object.freeze(['output-root', 'cache-root', 'allow-write', 'approval']);
export const OUTPUT_CAP = 50 * 1024;
export const INPUT_CAP = 64 * 1024 * 1024;
export const TOOL_NAMES = Object.freeze(Object.keys(READONLY).map(g => `agentkit_${g}`));
export function optionKeys(group, action) {
  const s = COMMANDS[group][action];
  return [...s.required, ...s.optional, ...COMMON_OPTIONS].filter(k => !FORBIDDEN.includes(k));
}
export function invocation(group, params) {
  exactKeys(params, ['action', 'options']);
  if (!Object.hasOwn(READONLY, group) || !READONLY[group].includes(params.action)) fail('wrapper-denied', 'Action is not in the closed read-only policy');
  const spec = COMMANDS[group][params.action]; const keys = optionKeys(group, params.action);
  exactKeys(params.options, spec.required, keys.filter(k => !spec.required.includes(k)));
  const argv = [group, params.action];
  for (const [key, value] of Object.entries(params.options)) {
    if (['max-bytes', 'max-input-bytes', 'step-index'].includes(key)) {
      if (!Number.isSafeInteger(value)) fail('wrapper-denied', 'Integer options require integer JSON values');
    } else if (typeof value !== 'string' || !value || value.length > 8192 || value.includes('\0')) fail('wrapper-denied', 'Options require nonempty strings');
    argv.push(`--${key}`, String(value));
  }
  const parsed = parseInvocation(argv);
  if (parsed.mutation || (params.options['max-bytes'] !== undefined && parsed.options['max-bytes'] > OUTPUT_CAP)) fail('wrapper-denied', 'Persistence or output beyond the tool cap is not allowed');
  return parsed;
}
export async function dataPath(value, roots, cwd, { allowMissing = false } = {}) {
  if (typeof value !== 'string' || !value || value.startsWith('@')) fail('wrapper-root-denied', 'Explicit ordinary data path required');
  const absolute = path.resolve(cwd, value);
  // Check before touching metadata outside the trusted data roots.
  if (!roots.some(root => overlaps(root, absolute))) fail('wrapper-root-denied', 'Data path is outside approved canonical roots');
  return canonicalPath(absolute, { allowMissing });
}
export async function prepare(group, params, cwd, extraRoots = []) {
  const parsed = invocation(group, params);
  const root = await canonicalPath(cwd);
  if (root === path.parse(root).root) fail('wrapper-root-denied', 'Filesystem root is not an acceptable default data root');
  const roots = [root, ...await Promise.all(extraRoots.map(r => canonicalPath(r)))];
  if (roots.some(r => r === path.parse(r).root)) fail('wrapper-root-denied', 'Filesystem root cannot be granted');
  const options = { ...parsed.options };
  for (const key of ['input', 'catalog', 'left', 'right', 'manifest', 'task', 'proposal', 'source-root', 'runtime-root', 'repo', 'candidate']) if (Object.hasOwn(options, key)) options[key] = await dataPath(options[key], roots, root);
  // Internal execution always uses JSON, even when model-facing text was requested.
  const format = options.format; options.format = 'json'; options['max-bytes'] = Math.min(params.options['max-bytes'] ?? OUTPUT_CAP, OUTPUT_CAP);
  return { group, action: parsed.action, options, roots: [...new Set(roots)], cwd: root, format };
}
export function validateResult(result, group, action, code) {
  exactKeys(result, ['version', 'group', 'action', 'outcome', 'diagnostics', 'provenance', 'data']);
  if (result.version !== VERSION || result.group !== group || result.action !== action || !['success', 'mismatch', 'unavailable', 'denied'].includes(result.outcome) || !Array.isArray(result.diagnostics) || !Array.isArray(result.provenance) || exitFor(result) !== code) fail('wrapper-result-contract', 'Worker result identity or exit contract differs');
  for (const d of result.diagnostics) if (!d || typeof d.code !== 'string') fail('wrapper-result-contract', 'Invalid diagnostic');
  canonicalJSON(result); return result;
}
export function refusal(group, action, code = 'wrapper-unavailable', outcome = 'unavailable') {
  return envelope(group, READONLY[group]?.includes(action) ? action : null, { outcome, diagnostics: [{ code, message: 'Read-only wrapper refused execution; no retry or unrestricted fallback' }] });
}

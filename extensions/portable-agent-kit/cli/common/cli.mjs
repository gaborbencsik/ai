import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { VERSION, KitError, envelope, exitFor, render, exactKeys, canonicalPath, fail } from './core.mjs';
import { parseInvocation, helpData, opencliDescription, COMMANDS } from './commands.mjs';
import { validateOpenCLI } from './validation.mjs';
import { emptyAdapters, mutationCleanupDiagnostic } from './adapters.mjs';

export async function loadGroup(group) {
  if (!Object.hasOwn(COMMANDS, group)) fail('invalid-usage', 'Unknown group');
  const url = new URL(`../groups/${group}/index.mjs`, import.meta.url);
  const file = fileURLToPath(url);
  try { await fs.lstat(file); } catch (e) { if (e.code === 'ENOENT') fail('unavailable-group', `Group implementation is not installed: ${group}`); throw e; }
  await canonicalPath(file);
  const module = await import(url.href);
  if (module.apiVersion !== VERSION || typeof module.execute !== 'function') fail('group-contract', 'Group module has unsupported API');
  return module.execute;
}
export async function runCLI(argv, { adapters = emptyAdapters, load = loadGroup, output = text => process.stdout.write(text), nodeVersion = process.versions.node } = {}) {
  let invocation; let result; let format = 'json'; let maxBytes = 65536;
  try {
    if (nodeVersion.split('.')[0] !== '24') fail('unavailable-runtime', 'Node 24 is required');
    invocation = parseInvocation(argv);
    format = invocation.options?.format ?? 'json'; maxBytes = invocation.options?.['max-bytes'] ?? 65536;
    if (invocation.kind === 'opencli') {
      const description = opencliDescription(); const check = await validateOpenCLI(description);
      if (!check.valid) fail('schema-mismatch', 'OpenCLI description failed pinned schema validation');
      output(JSON.stringify(description) + '\n'); return 0;
    }
    if (invocation.kind === 'help') result = envelope(invocation.group, invocation.action, { data: helpData(invocation.group, invocation.action) });
    else if (invocation.kind === 'version') result = envelope(null, null, { data: { version: VERSION } });
    else {
      if (invocation.mutation) adapters.require('authorization');
      const execute = await load(invocation.group);
      result = await execute({ action: invocation.action, options: Object.freeze(invocation.options), context: Object.freeze({ adapters, apiVersion: VERSION }) });
      exactKeys(result, ['version', 'group', 'action', 'outcome', 'diagnostics', 'provenance', 'data']);
      if (result.version !== VERSION || result.group !== invocation.group || result.action !== invocation.action || !Array.isArray(result.diagnostics) || !Array.isArray(result.provenance) || !['success', 'mismatch', 'unavailable', 'denied'].includes(result.outcome)) fail('group-contract', 'Group returned invalid result');
    }
  } catch (e) {
    const known = e instanceof KitError;
    const cleanup = mutationCleanupDiagnostic(e);
    result = envelope(invocation?.group ?? null, invocation?.action ?? null, { outcome: cleanup ? 'denied' : known && e.exitCode === 1 ? 'mismatch' : known && ['mutation-denied', 'recovery-required'].includes(e.code) ? 'denied' : 'unavailable', diagnostics: [{ code: known ? e.code : 'execution-failed', message: known ? e.message : 'Operation failed; raw error content withheld' }, ...(cleanup && (!known || e.code !== cleanup.code) ? [cleanup] : [])] });
  }
  try { output(render(result, { format, maxBytes })); }
  catch { output(JSON.stringify(envelope(null, null, { outcome: 'unavailable', diagnostics: [{ code: 'output-bound', message: 'Output cannot be represented within bounds' }] })) + '\n'); return 2; }
  return exitFor(result);
}

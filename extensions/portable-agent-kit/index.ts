import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { READONLY, TOOL_NAMES, optionKeys, OUTPUT_CAP, prepare, validateResult, refusal } from './pi/policy.mjs';
import { COMMANDS } from './cli/common/commands.mjs';
import { canonicalPath, render } from './cli/common/core.mjs';
import { SANDBOX, KIT_ROOT, WORKER, executables, sandboxProfile } from './pi/sandbox.mjs';

export { TOOL_NAMES };
const string = () => Type.String({ minLength: 1, maxLength: 8192 });
const optionSchema = (key: string) => key === 'format' ? Type.Union([Type.Literal('json'), Type.Literal('text')])
  : ['step-index', 'max-bytes', 'max-input-bytes'].includes(key) ? Type.Integer({ minimum: key === 'step-index' ? 0 : key === 'max-bytes' ? 1024 : 1, maximum: key === 'max-bytes' ? OUTPUT_CAP : key === 'max-input-bytes' ? 67108864 : Number.MAX_SAFE_INTEGER }) : string();
export const outputSchema = Type.Object({
  version: Type.Literal('1.0.0'), group: Type.Union([Type.String(), Type.Null()]), action: Type.Union([Type.String(), Type.Null()]),
  outcome: Type.Union(['success', 'mismatch', 'unavailable', 'denied'].map(x => Type.Literal(x))),
  diagnostics: Type.Array(Type.Object({ code: Type.String() }, { additionalProperties: true })), provenance: Type.Array(Type.Any()), data: Type.Any()
}, { additionalProperties: false });
export function parameters(group: string) {
  return Type.Union(READONLY[group].map((action: string) => {
    const required = COMMANDS[group][action].required;
    const properties = Object.fromEntries(optionKeys(group, action).map((key: string) => [key, required.includes(key) ? optionSchema(key) : Type.Optional(optionSchema(key))]));
    return Type.Object({ action: Type.Literal(action), options: Type.Object(properties, { additionalProperties: false }) }, { additionalProperties: false });
  }));
}

/** Trusted host code only: fixed extra data roots, never tool parameters/config files/env. */
export async function createReadonlyExtension(config: Readonly<{ extraRoots?: readonly string[] }> = {}) {
  if (Object.keys(config).some(key => key !== 'extraRoots') || config.extraRoots && (!Array.isArray(config.extraRoots) || config.extraRoots.length > 8)) throw new Error('Unsupported trusted root policy');
  const extraRoots = Object.freeze(await Promise.all((config.extraRoots ?? []).map(root => canonicalPath(root))));
  if (extraRoots.some(root => root === '/')) throw new Error('Filesystem root grants are forbidden');
  return function register(pi: ExtensionAPI) {
    for (const group of Object.keys(READONLY)) pi.registerTool({
      name: `agentkit_${group}`, label: `Agent-kit ${group}`, description: `Closed read-only ${group} actions. Output is redacted and bounded to 50KiB; no persisted full output. Default inactive. Canonical cwd data root only unless trusted host code supplies fixed extra roots. Unsupported manifest/Git/OS capabilities fail closed.`,
      parameters: parameters(group), outputSchema, exposure: 'direct', defaultActive: false,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async execute(_id, params, signal, _update, ctx) {
        let result; let format = 'json';
        try {
          if (signal?.aborted) throw new Error('aborted');
          if (typeof ctx?.isProjectTrusted !== 'function' || !ctx.isProjectTrusted()) {
            result = refusal(group, params?.action, 'wrapper-trust-unavailable', 'denied');
          } else {
            const request = await prepare(group, params, ctx.cwd, extraRoots); format = request.format;
            const binaries = executables();
            const profile = sandboxProfile({ ...binaries, roots: request.roots, code: KIT_ROOT });
            const payload = Buffer.from(JSON.stringify({ ...request, git: binaries.git })).toString('base64');
            if (payload.length > 131072) throw new Error('request-bound');
            const processResult = await pi.exec(SANDBOX, ['-p', profile, binaries.node, '--no-addons', WORKER, payload], { cwd: request.cwd, signal, timeout: 15000, maxBuffer: OUTPUT_CAP + 4096 });
            if (processResult.killed || processResult.truncated || signal?.aborted || ![0, 1, 2].includes(processResult.code)) throw new Error('worker-stopped');
            if (Buffer.byteLength(processResult.stdout) > OUTPUT_CAP) throw new Error('output-bound');
            result = validateResult(JSON.parse(processResult.stdout), group, request.action, processResult.code);
          }
        } catch (e) {
          const code = typeof e?.code === 'string' && e.code.startsWith('wrapper-') ? e.code : 'wrapper-execution-unavailable';
          result = refusal(group, params?.action, code, code.includes('denied') || code === 'wrapper-policy' ? 'denied' : 'unavailable');
        }
        // One bounded/redacted DTO is shared by content, details and structuredContent.
        const json = render(result, { maxBytes: OUTPUT_CAP });
        const safe = JSON.parse(json);
        return { content: [{ type: 'text', text: format === 'text' ? render(safe, { format: 'text', maxBytes: OUTPUT_CAP }) : json }], details: safe, structuredContent: safe, isError: ['denied', 'unavailable'].includes(safe.outcome) };
      }
    });
  };
}
export default async function (pi: ExtensionAPI) { (await createReadonlyExtension())(pi); }

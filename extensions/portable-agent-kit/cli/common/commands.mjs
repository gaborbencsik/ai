import { fail, positiveInteger, VERSION } from './core.mjs';

const define = (required, optional = [], mutation = false) => Object.freeze({ required: required.split(' ').filter(Boolean), optional, mutation });
export const COMMANDS = Object.freeze({
  occurrence: Object.freeze({ resolve: define('input catalog scenario-id step-index', ['base', 'source-root']), list: define('input catalog', ['base', 'source-root']), compare: define('left right') }),
  workspace: Object.freeze({ create: define('task manifest source-root output-root', [], true), verify: define('manifest', ['source-root']), diff: define('left right') }),
  runtime: Object.freeze({ check: define('manifest runtime-root'), locate: define('input'), attest: define('manifest runtime-root', ['output-root']) }),
  evidence: Object.freeze({ pack: define('manifest source-root output-root', [], true), verify: define('manifest'), 'compare-code': define('left right') }),
  delivery: Object.freeze({ check: define('task repo base candidate'), prepare: define('task repo base candidate output-root', [], true), commit: define('manifest repo message', [], true), verify: define('manifest repo') }),
  bookkeeping: Object.freeze({ propose: define('input catalog proposal', ['output-root']), validate: define('proposal input catalog'), apply: define('proposal input catalog', ['recovery-journal'], true), verify: define('manifest input catalog') }),
  metrics: Object.freeze({ extract: define('input', ['output-root']), summarize: define('manifest'), compare: define('left right') })
});
export const COMMON_OPTIONS = Object.freeze(['format', 'max-bytes', 'max-input-bytes', 'cache-root', 'allow-write', 'approval']);
export const FLAGS = Object.freeze(['allow-write']);
export function parseInvocation(argv) {
  if (!Array.isArray(argv) || argv.some(a => typeof a !== 'string')) fail('invalid-usage', 'Arguments must be strings');
  if (argv.length === 0 || (argv.length === 1 && argv[0] === '--help')) return { kind: 'help', group: null, action: null };
  if (argv.length === 1 && ['--version', '--opencli'].includes(argv[0])) return { kind: argv[0].slice(2), group: null, action: null };
  const [group, action, ...args] = argv;
  if (!Object.hasOwn(COMMANDS, group)) fail('invalid-usage', 'Unknown group');
  if (!action || action === '--help') {
    if (args.length) fail('invalid-usage', 'Help does not accept extra arguments');
    return { kind: 'help', group, action: null };
  }
  if (!Object.hasOwn(COMMANDS[group], action)) fail('invalid-usage', 'Unknown action');
  if (args.length === 1 && args[0] === '--help') return { kind: 'help', group, action };
  const spec = COMMANDS[group][action]; const allowed = [...spec.required, ...spec.optional, ...COMMON_OPTIONS]; const options = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i]; if (!token.startsWith('--') || token.includes('=')) fail('invalid-usage', 'Use named options with space-separated values');
    const key = token.slice(2);
    if (!allowed.includes(key) || Object.hasOwn(options, key)) fail('invalid-usage', 'Unknown or duplicate option');
    if (FLAGS.includes(key)) { options[key] = true; continue; }
    const value = args[++i]; if (!value || value.startsWith('--')) fail('invalid-usage', 'Option requires exactly one value'); options[key] = value;
  }
  if (spec.required.some(k => !Object.hasOwn(options, k))) fail('invalid-usage', 'Missing required option');
  options.format ??= 'json'; if (!['json', 'text'].includes(options.format)) fail('invalid-format', 'Supported formats are json and text');
  options['max-bytes'] = positiveInteger(options['max-bytes'] ?? 65536, { min: 1024, max: 1048576 });
  options['max-input-bytes'] = positiveInteger(options['max-input-bytes'] ?? 16777216, { max: 67108864 });
  if (Object.hasOwn(options, 'step-index')) options['step-index'] = positiveInteger(options['step-index'], { min: 0 });
  const mutation = spec.mutation || Object.hasOwn(options, 'output-root') || Object.hasOwn(options, 'cache-root');
  if (!mutation && (options['allow-write'] || options.approval)) fail('invalid-usage', 'Write options are invalid for this read-only invocation');
  if (mutation && (!options['allow-write'] || !options.approval)) fail('mutation-denied', 'Mutation requires explicit write flag and external approval locator');
  return { kind: 'action', group, action, options, mutation };
}
const exits = [{ code: 0, description: 'Success or equal comparison' }, { code: 1, description: 'Completed mismatch, difference or required noncomparability' }, { code: 2, description: 'Invalid, unavailable, denied or publication failed' }];
function option(name, required = false) {
  const flag = FLAGS.includes(name) || ['help', 'version', 'opencli'].includes(name);
  return { name: `--${name}`, required, description: name === 'approval' ? 'External operation-bound approval locator; JSON shape is not authority' : name,
    ...(flag ? {} : { arguments: [{ name, required: true, arity: { minimum: 1, maximum: 1 }, ...(name === 'format' ? { acceptedValues: ['json', 'text'] } : {}) }] }) };
}
export function opencliDescription() {
  return { opencli: '0.1', info: { title: 'agent-kit', version: VERSION, summary: 'Local bounded agent tooling' }, conventions: { groupOptions: false, optionSeparator: ' ' }, command: {
    name: 'agent-kit', interactive: false, options: ['help', 'version', 'opencli'].map(n => option(n)), exitCodes: exits,
    commands: Object.entries(COMMANDS).map(([group, actions]) => ({ name: group, interactive: false, options: [option('help')], commands: Object.entries(actions).map(([action, spec]) => ({ name: action, interactive: false, description: `${group} ${action}; implemented local action; valid supported inputs required, publication and requested external proof fail closed without trusted host capabilities`, exitCodes: exits,
      options: [...spec.required.map(n => option(n, true)), ...spec.optional.map(n => option(n)), ...COMMON_OPTIONS.map(n => option(n)), option('help')] })) }))
  } };
}
export function helpData(group = null, action = null) {
  return { usage: 'agent-kit <group> <action> [options]', groups: group ? { [group]: action ? { [action]: COMMANDS[group][action] } : COMMANDS[group] } : COMMANDS, commonOptions: COMMON_OPTIONS, help: '--help', opencli: '--opencli', version: VERSION, implementation: 'All 23 actions have group implementations; external authority/domain gates remain explicit. Missing modules return unavailable, never success; test coverage is not acceptance' };
}

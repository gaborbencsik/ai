// Fixed, private subprocess entry. It is never registered as a caller-selectable module.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const kit = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const request = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64').toString('utf8'));
// No credentials, host providers, NODE_PATH, Git injection, or caller adapters survive.
for (const key of Object.keys(process.env)) delete process.env[key];
process.env.PATH = path.dirname(request.git);
process.env.LC_ALL = 'C';
process.env.HOME = request.cwd;
const { fail, overlaps, readSnapshot, readJSON, canonicalPath, envelope, render, exactKeys, memberPath } = await import('../cli/common/core.mjs');
const { READONLY, FORBIDDEN } = await import('./policy.mjs');
const { sealSnapshotHandle } = await import('./snapshots.mjs');
const { createChildTracker } = await import('./children.mjs');
const children = createChildTracker(request.git);
process.once('SIGTERM', () => { void children.terminate().then(() => process.exit(2)); });
if (!Object.hasOwn(READONLY, request.group) || !READONLY[request.group].includes(request.action) || Object.keys(request.options).some(k => FORBIDDEN.includes(k))) fail('wrapper-denied', 'Closed read-only operation required');
const roots = request.roots;
if (!Array.isArray(roots) || !roots.length || roots.includes('/') || process.cwd() !== request.cwd) fail('wrapper-policy', 'Canonical worker roots required');
const original = Object.fromEntries(Object.entries(fsp).filter(([, v]) => typeof v === 'function'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const schemas = new Set([
  'cli/schemas/common.schema.json', 'cli/schemas/widget-step-patterns.schema.json',
  'cli/groups/workspace/schema.json', 'cli/groups/delivery/schema.json',
  'cli/groups/evidence/evidence.schema.json', 'cli/groups/evidence/code.schema.json',
  'cli/groups/runtime/runtime.schema.json', 'cli/groups/metrics/metrics.schema.json'
].map(p => path.join(kit, p)));
const pins = new Map(); const gitPins = new Map(); const routingPins = new Map();
const repositories = new Map(); const limitedDiscovery = new Set(); let pinnedBytes = 0;
const absolute = value => value instanceof URL ? fileURLToPath(value) : path.resolve(String(value));
const inside = value => roots.some(root => overlaps(root, value));
function check(value, metadata = false) {
  const p = absolute(value);
  if (inside(p) || schemas.has(p)) return p;
  if (metadata && (roots.some(root => overlaps(p, root)) || overlaps(kit, p) || overlaps(p, kit))) return p;
  fail('wrapper-root-denied', 'Actual filesystem read is outside approved data roots');
}
// All algorithm filesystem APIs go through the shared node:fs/promises object.
// Loader/CJS dependency reads are separate trusted-code reads inside the OS profile.
for (const name of ['lstat', 'stat', 'access', 'realpath', 'readdir']) fsp[name] = async (file, ...args) => original[name](check(file, name !== 'readdir'), ...args);
for (const name of ['readFile', 'readlink', 'opendir']) fsp[name] = async (file, ...args) => original[name](check(file), ...args);
fsp.open = async (file, flags, ...args) => {
  const p = check(file);
  if (typeof flags === 'string' ? flags !== 'r' : (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND))) fail('wrapper-write-denied', 'Worker file opens are read-only');
  const handle = await original.open(p, flags, ...args);
  const pin = pins.get(p);
  if (pin) sealSnapshotHandle(handle, pin);
  return handle;
};
for (const name of ['appendFile', 'chmod', 'chown', 'copyFile', 'cp', 'link', 'lchmod', 'lchown', 'lutimes', 'mkdir', 'mkdtemp', 'rename', 'rm', 'rmdir', 'symlink', 'truncate', 'unlink', 'utimes', 'writeFile']) if (fsp[name]) fsp[name] = async () => fail('wrapper-write-denied', 'Worker filesystem mutation is forbidden');
syncBuiltinESMExports();

async function data(value, missing = false) {
  const p = path.resolve(request.cwd, value);
  if (!inside(p)) fail('wrapper-root-denied', 'Manifest-indirect data path escapes approved roots');
  return canonicalPath(p, { allowMissing: missing });
}
async function pin(file, json = true) {
  const p = await data(file);
  if (pins.has(p)) return pins.get(p).value;
  const snapshot = json ? await readJSON(p, { maxBytes: request.options['max-input-bytes'], rejectHardlinks: true }) : await readSnapshot(p, { maxBytes: request.options['max-input-bytes'], rejectHardlinks: true });
  pinnedBytes += snapshot.length;
  if (pinnedBytes > 64 * 1024 * 1024 || pins.size >= 10000) fail('input-bound', 'Aggregate preflight snapshot bound exceeded');
  pins.set(p, snapshot); return snapshot.value;
}
async function paths(value, file) {
  if (!value || typeof value !== 'object') return;
  // Reuse the reviewed document contracts before extracting indirect paths.
  if (value.kind === 'workspace' && file) await (await import('../cli/groups/workspace/contracts.mjs')).workspaceInput(file, request.options);
  if (['prepared', 'delivery'].includes(value.kind) && file) await (await import('../cli/groups/delivery/contracts.mjs')).preparedInput(file, request.options, value.kind);
  if (value.kind === 'code') {
    const common = await (await import('../cli/common/manifests.mjs')).validateManifest(value, { kind: 'code' });
    if (!common.valid) return; // Preserve the CLI's completed schema-mismatch result without hidden code reads.
    const domain = await (await import('../cli/common/validation.mjs')).validateSchema(value.data, path.join(kit, 'cli/groups/evidence/code.schema.json'));
    if (!domain.valid) fail('input-shape', 'Unsupported code domain projection');
  }
  if (value.kind === 'bookkeeping-intent') (await import('../cli/groups/bookkeeping/contracts.mjs')).validateIntent(value);
  if (value.kind === 'bookkeeping-proposal') (await import('../cli/groups/bookkeeping/contracts.mjs')).validateProposalShape(value);
  // These are the path-bearing read contracts in the reviewed groups; opaque
  // source identities, URLs, semantic refs and historical prose do not select reads.
  if (value.kind === 'workspace') {
    await data(value.data.root); await data(value.data.repo);
    for (const d of value.data.dependencies) await data(d.sourcePath);
    await gitRoot(value.data.repo);
  }
  if (value.kind === 'code') { await data(value.data.repo); await gitRoot(value.data.repo); }
  if (['prepared', 'delivery'].includes(value.kind)) {
    const root = await data(value.data.root); await data(value.data.repo); await gitRoot(value.data.repo);
    await paths(await pin(path.join(root, 'task.json'))); await paths(await pin(path.join(root, 'candidate.json')));
  }
  if (value.kind === 'bookkeeping-intent') await data(value.publication.root);
  if (value.kind === 'bookkeeping-proposal') {
    await data(value.root); await data(value.journalPath, true); await data(value.intent.publication.root);
    for (const f of value.files) await data(f.path);
  }
  if (value.kind === 'bookkeeping-receipt') await paths(value.proposal);
}
const configKeys = {
  core: ['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode', 'symlinks', 'untrackedcache', 'fsmonitor'],
  user: ['name', 'email'], extensions: ['objectformat'],
  remote: ['url', 'fetch'], branch: ['remote', 'merge']
};
function config(bytes) {
  let section = '';
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    const s = line.trim(); if (!s || /^[#;]/.test(s)) continue;
    const header = /^\[([a-zA-Z]+)(?: "[^"\\\r\n]*")?\]$/.exec(s);
    if (header) { section = header[1].toLowerCase(); if (!configKeys[section]) fail('wrapper-git-config-denied', 'Unsupported local Git configuration section'); continue; }
    const entry = /^([a-zA-Z]+)\s*=\s*([^\\\r\n]*)$/.exec(s);
    if (!entry || !configKeys[section]?.includes(entry[1].toLowerCase())) fail('wrapper-git-config-denied', 'Unsupported local Git configuration key');
    if (section === 'core' && ['bare', 'fsmonitor', 'untrackedcache'].includes(entry[1].toLowerCase()) && entry[2].trim() !== 'false') fail('wrapper-git-config-denied', 'External or mutating Git behavior is not allowed');
  }
}
async function gitRoot(value) {
  const requested = await data(value); let root = requested; let stat;
  // Preserve legitimate ancestor discovery only while it remains inside an
  // approved data root. Never let Git itself discover an unreviewed ancestor.
  for (;;) {
    try { stat = await original.lstat(path.join(root, '.git')); break; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const parent = path.dirname(root);
    if (parent === root || !inside(parent)) {
      repositories.set(requested, requested); limitedDiscovery.add(requested); return requested;
    }
    root = await data(parent);
  }
  const control = path.join(root, '.git');
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('wrapper-git-dir-denied', 'External gitdir and linked-worktree files are not supported');
  repositories.set(requested, root);
  await data(control);
  let count = 0;
  async function walk(dir) {
    for (const name of await original.readdir(dir)) {
      if (++count > 10000) fail('input-bound', 'Git control entry bound exceeded');
      const p = path.join(dir, name); const s = await original.lstat(p);
      if (s.isSymbolicLink() || (!s.isFile() && !s.isDirectory()) || s.isFile() && s.nlink > 1) fail('wrapper-git-dir-denied', 'Git control aliases and special files are forbidden');
      if (s.isDirectory()) await walk(p);
    }
  }
  await walk(control);
  for (const member of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates', 'info/grafts', 'shallow']) {
    const p = path.join(control, member);
    try {
      await original.lstat(p);
      const snapshot = await readSnapshot(p, { maxBytes: 65536, rejectHardlinks: true });
      if (snapshot.length) fail('wrapper-git-indirect-denied', 'External/alternate/shallow Git object routing is unsupported');
      routingPins.set(p, snapshot.sha256);
    } catch (e) { if (e.code !== 'ENOENT') throw e; routingPins.set(p, null); }
  }
  const p = path.join(control, 'config');
  try {
    await original.lstat(p);
    const snapshot = await readSnapshot(p, { maxBytes: 65536, rejectHardlinks: true });
    config(snapshot.bytes); gitPins.set(p, snapshot.sha256);
  } catch (e) { if (e.code !== 'ENOENT') throw e; gitPins.set(p, null); }
  return root;
}
const allowedGitCommands = new Set(['rev-parse', 'show', 'ls-tree', 'cat-file', 'symbolic-ref', 'check-ref-format', 'config', 'ls-files', 'diff', 'check-ignore']);
function gitCall(command, args, options = {}) {
  if (children.stopping) fail('wrapper-aborted', 'Worker is stopping; no new Git invocation allowed');
  if (command !== 'git' || options.shell || options.input || !Array.isArray(args)) fail('wrapper-exec-denied', 'Only reviewed read-only Git calls are allowed');
  const c = args.indexOf('-C'); const root = c < 0 ? null : absolute(args[c + 1]);
  if (!root || !inside(root)) fail('wrapper-root-denied', 'Git root is outside approved data roots');
  const tail = args.slice(c + 2);
  while (tail[0] === '-c') {
    if (!['protocol.allow=never', 'core.fsmonitor=false', 'core.untrackedCache=false'].includes(tail[1])) fail('wrapper-exec-denied', 'Unsupported Git command configuration');
    tail.splice(0, 2);
  }
  const verb = tail[0];
  if (!allowedGitCommands.has(verb) || verb === 'config' && tail[1] !== '--get-regexp') fail('wrapper-exec-denied', 'Git operation is not read-only');
  const repository = repositories.get(root);
  if (!repository || !inside(repository)) fail('wrapper-git-dir-denied', 'Git root was not confined by preflight');
  const control = path.join(repository, '.git');
  if (fs.existsSync(control) && (!fs.lstatSync(control).isDirectory() || fs.lstatSync(control).isSymbolicLink())) fail('wrapper-git-dir-denied', 'Git control identity changed');
  if (fs.existsSync(control) && fs.realpathSync(control) !== control) fail('wrapper-git-dir-denied', 'Git control path became an alias');
  const boundedHash = file => {
    if (!fs.existsSync(file)) return null;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > 65536 || fs.realpathSync(file) !== file) fail('wrapper-git-indirect-denied', 'Git routing/configuration path changed or exceeds bounds');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      if (!before.isFile() || before.nlink > 1n || before.size > 65536n) fail('wrapper-git-indirect-denied', 'Git routing/configuration input is unsafe or oversized');
      const buffer = Buffer.alloc(65537); let length = 0;
      while (length < buffer.length) { const count = fs.readSync(fd, buffer, length, buffer.length - length, null); if (!count) break; length += count; }
      const identity = s => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
      const after = fs.fstatSync(fd, { bigint: true }); const live = fs.lstatSync(file, { bigint: true });
      if (length > 65536 || identity(before) !== identity(after) || identity(after) !== identity(live) || fs.realpathSync(file) !== file) fail('wrapper-git-indirect-denied', 'Git routing/configuration changed during bounded read');
      return digest(buffer.subarray(0, length));
    } finally { fs.closeSync(fd); }
  };
  for (const member of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates', 'info/grafts', 'shallow']) {
    const file = path.join(control, member); const expectedRoute = routingPins.get(file); const actualRoute = boundedHash(file);
    if (expectedRoute === undefined ? actualRoute !== null : expectedRoute !== actualRoute) fail('wrapper-git-indirect-denied', 'Git routing changed after preflight');
  }
  const configPath = path.join(control, 'config'); const expected = gitPins.get(configPath);
  const actual = boundedHash(configPath);
  if (expected === undefined && actual !== null || expected !== undefined && expected !== actual) fail('wrapper-git-config-denied', 'Git configuration changed after preflight');
  // Freeze directory selection; no ancestor discovery or inherited configuration.
  const fixed = ['--git-dir', control, '--work-tree', repository, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'protocol.allow=never', ...args];
  const env = { PATH: path.dirname(request.git), HOME: request.cwd, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0' };
  return [request.git, fixed, { ...options, env, shell: false }];
}
const spawn = cp.spawn; const execFile = cp.execFile;
cp.spawn = (command, args, options) => children.track(spawn(...gitCall(command, args, options)));
cp.execFile = (command, args, options, callback) => children.track(execFile(...gitCall(command, args, options), callback));
cp.execFile[promisify.custom] = (command, args, options) => {
  const promise = promisify(execFile)(...gitCall(command, args, options)); children.track(promise.child); return promise;
};
// promisify(execFile) captures this wrapper when the group is imported below.
syncBuiltinESMExports();

try {
  for (const key of ['input', 'catalog', 'left', 'right', 'manifest', 'task', 'proposal', 'candidate']) if (request.options[key]) {
    const value = await pin(request.options[key], !(request.group === 'metrics' && request.action === 'extract' && key === 'input'));
    await paths(value, request.options[key]);
  }
  if (request.group === 'runtime') {
    if (request.action === 'locate') {
      const input = pins.get(request.options.input).value;
      exactKeys(input, ['version', 'manifestSha256', 'candidates']);
      if (input.version !== '1.0.0' || !/^[a-f0-9]{64}$/.test(input.manifestSha256) || !Array.isArray(input.candidates) || !input.candidates.length || input.candidates.length > 10000) fail('input-shape', 'Unsupported bounded runtime candidates');
      const seen = new Set();
      for (const candidate of input.candidates) {
        exactKeys(candidate, ['root', 'manifest']); memberPath(candidate.manifest);
        const root = await data(candidate.root);
        if (seen.has(root)) fail('input-shape', 'Duplicate runtime candidate root'); seen.add(root); const manifest = await data(path.join(root, candidate.manifest)); await pin(manifest);
        const { NATIVE_PINS } = await import('../cli/groups/runtime/native.mjs');
        if (pins.get(manifest).sha256 === input.manifestSha256 && pins.get(manifest).sha256 === NATIVE_PINS['runtime-provenance.json']) {
          for (const name of ['asset-manifest.json', 'build-reuse.json']) await pin(path.join(path.dirname(manifest), name));
          await pin(path.join(path.dirname(manifest), 'SHA256SUMS'), false);
        }
      }
    } else {
      const root = path.dirname(request.options.manifest);
      const { NATIVE_PINS } = await import('../cli/groups/runtime/native.mjs');
      if (pins.get(request.options.manifest).sha256 === NATIVE_PINS['runtime-provenance.json']) {
        for (const name of ['asset-manifest.json', 'build-reuse.json']) await pin(path.join(root, name));
        await pin(path.join(root, 'SHA256SUMS'), false);
      }
    }
  }
  if (request.options.repo) await gitRoot(request.options.repo);
  if (request.group === 'occurrence' && request.action !== 'compare') await gitRoot(request.options['source-root'] ?? request.cwd);
  if (request.group === 'evidence' && request.action === 'verify') await gitRoot(path.dirname(request.options.manifest));
  const { runCLI } = await import('../cli/common/cli.mjs');
  const argv = [request.group, request.action, ...Object.entries(request.options).flatMap(([k, v]) => [`--${k}`, String(v)])];
  let output = '';
  const code = await runCLI(argv, { output: text => { output += text; } });
  await children.terminate();
  const result = JSON.parse(output);
  if (limitedDiscovery.size) result.diagnostics.push({ code: 'wrapper-confined-git-discovery', message: 'No approved Git directory found; outside-root repository/ignore policy is unqualified' });
  process.stdout.write(render(result, { maxBytes: request.options['max-bytes'] })); process.exitCode = code;
} catch (e) {
  await children.terminate();
  const known = typeof e?.code === 'string' && e.code.startsWith('wrapper-');
  const result = envelope(request.group, request.action, { outcome: known ? 'denied' : 'unavailable', diagnostics: [{ code: known ? e.code : 'wrapper-preflight-unavailable', message: 'Confined worker failed closed; raw diagnostics withheld' }] });
  process.stdout.write(render(result, { maxBytes: request.options['max-bytes'] })); process.exitCode = 2;
}

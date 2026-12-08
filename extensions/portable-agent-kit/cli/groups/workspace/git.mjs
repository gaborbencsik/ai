import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { canonicalPath, memberPath, fail, KitError, canonicalJSON, sha256 } from '../../common/core.mjs';

export const STREAM_LIMIT = 256 * 1024 * 1024;
export const IGNORED_LIMITS = Object.freeze({ maxMembers: 1000, maxInventoryBytes: 1048576, maxTotalBytes: 64 * 1048576 });
const objectPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export function objectId(value) { if (typeof value !== 'string' || !objectPattern.test(value)) fail('input-shape', 'Full Git object identity required'); return value; }
export function safeMember(value) { memberPath(value); if (value.split('/').some(p => ['.git', '.hg', '.svn'].includes(p)) || /[\x00-\x1f\x7f]/.test(value)) fail('unsafe-path', 'Control paths are protected'); return value; }
export function gitEnvironment(extra = {}) {
  // Do not inherit caller-supplied Git directory/index/config injection or optional index refreshes.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C', ...extra };
}
export async function git(repo, args, { input, env = {}, maxBytes = 67108864, maxRecords, stream = false, allowed = [0] } = {}) {
  const child = spawn('git', ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', repo, ...args], { env: gitEnvironment(env), stdio: ['pipe', 'pipe', 'pipe'] });
  const hash = createHash('sha256'); const chunks = []; let length = 0; let records = 0; let errorLength = 0; let exceeded = false;
  child.stdout.on('data', bytes => { length += bytes.length; if (maxRecords !== undefined) for (let i=bytes.indexOf(0);i!==-1;i=bytes.indexOf(0,i+1)) records++; if (length > maxBytes || (maxRecords !== undefined && records > maxRecords)) { exceeded = true; child.kill(); return; } hash.update(bytes); if (!stream) chunks.push(bytes); });
  child.stderr.on('data', bytes => { errorLength += bytes.length; if (errorLength > 65536) { exceeded = true; child.kill(); } });
  child.stdin.on('error', () => {}); child.stdin.end(input);
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  if (exceeded) fail('input-bound', 'Git stream exceeds bound; no truncated validation');
  if (!allowed.includes(code)) fail('git-failed', 'Git operation failed; raw diagnostics withheld');
  return { bytes: stream ? undefined : Buffer.concat(chunks), length, sha256: hash.digest('hex'), code };
}
export async function gitText(repo, args, options) { return (await git(repo, args, options)).bytes.toString('utf8').trim(); }
export async function repository(value) {
  const root = await canonicalPath(value); if (await gitText(root, ['rev-parse', '--show-toplevel']) !== root) fail('unsafe-repo', 'Explicit repository root required');
  const control = await canonicalPath(await gitText(root, ['rev-parse', '--absolute-git-dir']));
  const common = await canonicalPath(path.resolve(root, await gitText(root, ['rev-parse', '--git-common-dir'])));
  if (control !== common || control !== path.join(root, '.git')) fail('unsafe-repo', 'Linked worktrees and external Git control directories are unsupported');
  await canonicalPath(path.join(control,'objects'));
  await canonicalPath(path.join(control,'HEAD'));
  const filters = await git(root, ['config', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'], { allowed: [0, 1] });
  if (filters.code === 0 && filters.length) fail('unsafe-repo', 'External Git filters are unsupported; no implicit execution');
  try { if ((await fs.stat(path.join(control, 'info/grafts'))).size) fail('unsafe-repo', 'Legacy Git grafts unsupported'); } catch (e) { if (e instanceof KitError || e.code !== 'ENOENT') throw e; }
  const head = objectId(await gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']));
  const result = await git(root, ['symbolic-ref', '-q', 'HEAD'], { allowed: [0, 1] });
  const ref = result.code === 0 ? result.bytes.toString('utf8').trim() : null;
  if (ref && (await git(root, ['check-ref-format', ref])).code !== 0) fail('unsafe-ref', 'Invalid symbolic HEAD');
  const format = await gitText(root, ['rev-parse', '--show-object-format']);
  return { root, control, head, ref, format };
}
export function blobId(bytes, format = 'sha1') { return createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); }
export async function committedFile(repo, base, member, maxBytes = 67108864, env = {}) {
  objectId(base); safeMember(member);
  const result = await git(repo, ['ls-tree', '-z', base, '--', `:(literal)${member}`], { env });
  const records = result.bytes.toString('utf8').split('\0').filter(Boolean);
  if (records.length !== 1) fail('missing-source', 'Allowlisted committed source missing');
  const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(records[0]);
  if (!match || match[3] !== member) fail('unsupported-source', 'Only regular committed files supported');
  const blob = objectId(match[2]); const snapshot = await git(repo, ['cat-file', 'blob', blob], { env, maxBytes });
  return { path: member, blob, mode: match[1], sha256: snapshot.sha256, length: snapshot.length, bytes: snapshot.bytes };
}
export async function streamFile(file, { optional = false, maxBytes = STREAM_LIMIT } = {}) {
  let handle;
  try {
    if (optional) { try { await fs.lstat(file); } catch (e) { if (e.code === 'ENOENT') { await canonicalPath(path.dirname(file)); return { present: false }; } throw e; } }
    await canonicalPath(file); handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true }); if (!before.isFile() || before.nlink > 1n) fail('unsafe-input', 'Unaliased regular preservation input required');
    if (before.size > BigInt(maxBytes)) fail('input-bound', 'Preservation stream exceeds 256 MiB cap');
    const key = s => `${s.dev}:${s.ino}:${s.size}:${s.mode}:${s.mtimeNs}:${s.ctimeNs}`;
    const hash = createHash('sha256'); let length = 0; const buffer = Buffer.alloc(65536);
    for (;;) { const { bytesRead } = await handle.read(buffer); if (!bytesRead) break; length += bytesRead; if (length > maxBytes) fail('input-bound', 'Preservation stream exceeds 256 MiB cap'); hash.update(buffer.subarray(0, bytesRead)); }
    const after = await handle.stat({ bigint: true }); const live = await fs.lstat(file, { bigint: true });
    await canonicalPath(file); if (key(before) !== key(after) || key(after) !== key(live)) fail('input-changed', 'Preservation input changed during streaming');
    return { present: true, sha256: hash.digest('hex'), length, mode: Number(before.mode & 0o777n) };
  } catch (e) { if (e instanceof KitError) throw e; if (optional && e.code === 'ENOENT') return { present: false }; if (optional) { try { await fs.lstat(file); } catch (s) { if (s.code === 'ENOENT') return { present: false }; } } fail('unreadable-input', 'Cannot read preservation input'); }
  finally { await handle?.close(); }
}
const ignoredIdentity = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mode}:${stat.mtimeNs}:${stat.ctimeNs}`;
const ignoredLimitMessage = `Ignored preservation is incomplete; limits: ${IGNORED_LIMITS.maxMembers} members, ${IGNORED_LIMITS.maxInventoryBytes} inventory bytes, ${IGNORED_LIMITS.maxTotalBytes} content bytes; no omitted descendants are accepted`;
async function ignoredInventory(repo) {
  let result;
  try { result = await git(repo.root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], { maxBytes: IGNORED_LIMITS.maxInventoryBytes, maxRecords: IGNORED_LIMITS.maxMembers }); }
  catch (e) { if (e instanceof KitError && e.code === 'input-bound') fail('preservation-incomplete', ignoredLimitMessage); throw e; }
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(result.bytes); } catch { fail('preservation-incomplete', 'Ignored inventory contains unsupported path encoding; no complete preservation proof'); }
  if (text && !text.endsWith('\0')) fail('preservation-incomplete', 'Incomplete ignored-member inventory');
  const members = text.split('\0').filter(Boolean).sort();
  if (members.length > IGNORED_LIMITS.maxMembers || new Set(members).size !== members.length) fail('preservation-incomplete', ignoredLimitMessage);
  for (const member of members) { if (member.endsWith('/')) fail('preservation-incomplete', 'Git omitted ignored directory descendants; no complete preservation proof'); safeMember(member); }
  return { members, sha256: result.sha256, length: result.length };
}
export async function ignoredPreservation(repo) {
  const inventory = await ignoredInventory(repo); const metadata = new Map(); let totalBytes = 0;
  // Reject count/size/container limits before hashing any ignored file: never mass-hash a dependency tree.
  for (const member of inventory.members) {
    const target = await canonicalPath(path.join(repo.root, member)); let stat;
    try { stat = await fs.lstat(target, { bigint: true }); } catch { fail('preservation-incomplete', 'Ignored member disappeared during inventory'); }
    if (!stat.isFile()) fail('preservation-incomplete', 'Git ignored inventory includes an unsupported container or special file');
    if (stat.nlink > 1n) fail('unsafe-input', 'Aliased ignored preservation input unsupported');
    if (stat.size > BigInt(IGNORED_LIMITS.maxTotalBytes) || BigInt(totalBytes) + stat.size > BigInt(IGNORED_LIMITS.maxTotalBytes)) fail('preservation-incomplete', ignoredLimitMessage);
    totalBytes += Number(stat.size); metadata.set(member, { target, identity: ignoredIdentity(stat), length: Number(stat.size) });
  }
  const files = []; let hashedBytes = 0;
  for (const [member, meta] of metadata) {
    let file; try { file = await streamFile(meta.target, { maxBytes: IGNORED_LIMITS.maxTotalBytes - hashedBytes }); } catch (e) { if (e instanceof KitError && ['input-bound', 'input-changed', 'unreadable-input'].includes(e.code)) fail('preservation-incomplete', 'Ignored content changed or exceeded preservation limits during read'); throw e; }
    hashedBytes += file.length; if (file.length !== meta.length) fail('preservation-incomplete', 'Ignored member length changed during preservation read');
    files.push({ path: member, ...file });
  }
  const readback = await ignoredInventory(repo);
  if (readback.sha256 !== inventory.sha256 || readback.length !== inventory.length) fail('preservation-incomplete', 'Ignored membership changed during preservation read');
  for (const meta of metadata.values()) { await canonicalPath(meta.target); let stat; try { stat = await fs.lstat(meta.target, { bigint: true }); } catch { fail('preservation-incomplete', 'Ignored member disappeared during readback'); } if (ignoredIdentity(stat) !== meta.identity) fail('preservation-incomplete', 'Ignored member changed during preservation read'); }
  return { version: '1.0.0', complete: true, limits: IGNORED_LIMITS, inventorySha256: inventory.sha256, inventoryLength: inventory.length, memberCount: files.length, totalBytes, files };
}
export function assertIgnoredCoverage(value) {
  const ignored = value?.ignored; const bounded = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const incomplete = () => fail('preservation-incomplete', 'Receipt lacks bounded complete ignored-member preservation; isolated preparation must be regenerated');
  if (value?.coverage?.ignoredDescendants !== 'complete' || ignored?.version !== '1.0.0' || ignored.complete !== true || !Array.isArray(ignored.files) || ignored.files.length !== ignored.memberCount || !bounded(ignored.memberCount, IGNORED_LIMITS.maxMembers) || !bounded(ignored.totalBytes, IGNORED_LIMITS.maxTotalBytes) || !bounded(ignored.inventoryLength, IGNORED_LIMITS.maxInventoryBytes) || !/^[a-f0-9]{64}$/.test(ignored.inventorySha256 ?? '') || !ignored.limits || Object.keys(ignored.limits).length !== Object.keys(IGNORED_LIMITS).length || Object.entries(IGNORED_LIMITS).some(([k,n]) => ignored.limits[k] !== n)) incomplete();
  const seen = new Set(); let length = 0; let inventoryLength = 0;
  for (const file of ignored.files) { safeMember(file.path); if (seen.has(file.path) || file.present !== true || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') || !bounded(file.length, IGNORED_LIMITS.maxTotalBytes) || !bounded(file.mode, 0o777)) incomplete(); seen.add(file.path); length += file.length; inventoryLength += Buffer.byteLength(file.path) + 1; }
  if (length !== ignored.totalBytes || inventoryLength !== ignored.inventoryLength) incomplete();
}
export async function preservation(repo, members = [], excluded = [], base = repo.head) {
  const index = await streamFile(path.join(repo.control, 'index'), { optional: true });
  const shared = []; for (const name of (await fs.readdir(repo.control)).filter(n => /^sharedindex\.[a-f0-9]+$/.test(n)).sort()) shared.push({ path: name, ...await streamFile(path.join(repo.control, name)) });
  const entries = await git(repo.root, ['ls-files', '--stage', '-z'], { maxBytes: 16777216 });
  if (/(?:^|\0)160000 /.test(entries.bytes.toString('utf8'))) fail('unsafe-repo', 'Nested Git submodules are unsupported preservation inputs');
  // Hash the complete unrelated tracked stream; discover only bounded Git member lists, never walk dependency trees.
  const diff = await git(repo.root, ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames', base, '--', '.', ...excluded.map(p => `:(exclude,literal)${p}`)], { stream: true, maxBytes: STREAM_LIMIT });
  const names = await git(repo.root, ['ls-files', '-z', '--others', '--exclude-standard'], { maxBytes: 16777216 });
  const untracked = names.bytes.toString('utf8').split('\0').filter(Boolean).filter(p => !excluded.includes(p));
  if (untracked.length > 10000) fail('input-bound', 'Untracked preservation member count exceeds bound');
  const ignored = await ignoredPreservation(repo); const ignoredFiles = new Map(ignored.files.map(f => [f.path, f]));
  const explicit = []; for (const member of [...new Set([...members, ...untracked])].sort()) { safeMember(member); explicit.push(ignoredFiles.get(member) ?? { path: member, ...await streamFile(path.join(repo.root, member), { optional: true }) }); }
  const coverage = { tracked: 'complete-unrelated-diff', index: 'raw-bytes-or-absence', untracked: 'bounded-git-member-list', ignored: 'bounded-complete-git-member-list', ignoredDescendants: 'complete' };
  const data = { index, shared, diff: { sha256: diff.sha256, length: diff.length }, ignored, explicit, coverage };
  return { ...data, sha256: sha256(canonicalJSON(data)) };
}
export async function ensureEmpty(root) { await canonicalPath(root); if (!(await fs.stat(root)).isDirectory() || (await fs.readdir(root)).length) fail('output-not-empty', 'Existing empty isolated output directory required'); }
export function proof(snapshot) { return { path: snapshot.path, sha256: snapshot.sha256, length: snapshot.length }; }

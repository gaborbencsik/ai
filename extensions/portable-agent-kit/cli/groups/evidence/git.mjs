import { spawn } from 'node:child_process';
import { canonicalPath, memberPath, fail, sha256, LIMITS, exactKeys } from '../../common/core.mjs';
export async function git(repo, args, { maxBytes = LIMITS.inputBytes, allowed = [0] } = {}) {
  repo = await canonicalPath(repo);
  // Only the explicit local root/configuration may select the repository. Reads must never fetch.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0' });
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repo, '-c', 'protocol.allow=never', ...args], { shell: false, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let length = 0; let error = null;
    child.stdout.on('data', bytes => { length += bytes.length; if (length > maxBytes) { error = 'input-bound'; child.kill(); } else chunks.push(bytes); });
    // Never return Git diagnostics, which can contain raw paths/content. Drain without buffering.
    child.stderr.on('data', () => {});
    child.on('error', () => { error = 'unavailable-git'; });
    child.on('close', code => { if (error) { try { fail(error, 'Bounded committed-source read failed'); } catch (e) { reject(e); } } else if (!allowed.includes(code)) { try { fail('unavailable-proof', 'Committed Git proof unavailable'); } catch (e) { reject(e); } } else resolve({ bytes: Buffer.concat(chunks), code }); });
  });
}
export async function committedBytes({ repo, commit, path: member, blob, sha256: hash, length, mode }, options = {}) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob)) fail('input-shape', 'Exact committed source identities required');
  memberPath(member);
  const pinned = await git(repo, ['rev-parse', '--verify', `${commit}^{commit}`], options);
  if (pinned.bytes.toString('utf8').trim() !== commit) fail('unavailable-proof', 'Exact commit unavailable');
  const tree = await git(repo, ['ls-tree', '-z', commit, '--', member], options);
  const records = tree.bytes.toString('utf8').split('\0').filter(Boolean);
  if (records.length !== 1) fail('unavailable-proof', 'Exact committed member unavailable');
  const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(records[0]);
  if (!match || match[3] !== member) fail('unsafe-input', 'Committed regular code member required');
  const s = await git(repo, ['cat-file', 'blob', `${commit}:${member}`], options);
  return { bytes: s.bytes, actual: { path: member, blob: match[2], sha256: sha256(s.bytes), length: s.bytes.length, mode: match[1] }, matches: match[2] === blob && sha256(s.bytes) === hash && s.bytes.length === length && match[1] === mode };
}
export async function ignoredAt(root, member) {
  memberPath(member);
  const probe = await git(root, ['rev-parse', '--is-inside-work-tree'], { allowed: [0, 128], maxBytes: 1024 });
  if (probe.code !== 0) return null; // No repository policy exists; declared ignored inclusion still applies.
  const result = await git(root, ['check-ignore', '--no-index', '-q', '--', member], { allowed: [0, 1], maxBytes: 1024 });
  return result.code === 0;
}
export async function verifyResolved(reference, adapters, options) {
  if (!adapters.has('resolver')) fail('unavailable-proof', 'Authorized semantic resolver unavailable; references remain opaque metadata');
  const resolver = adapters.require('resolver'); const p = await resolver.resolve({ reference });
  if (!p) fail('unavailable-proof', 'Authorized dereferenced proof unavailable');
  exactKeys(p, ['reference', 'source']);
  if (p.reference !== reference) fail('unavailable-proof', 'Resolver reference identity differs');
  exactKeys(p.source, ['repo', 'commit', 'path', 'blob', 'sha256', 'length', 'mode']);
  const checked = await committedBytes(p.source, { maxBytes: options['max-input-bytes'] });
  if (!checked.matches) fail('unavailable-proof', 'Dereferenced committed proof differs');
  return { reference, resolution: 'verified-committed-bytes', sha256: checked.actual.sha256 };
}

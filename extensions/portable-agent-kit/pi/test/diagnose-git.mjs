// One owner-authorized diagnostic only, not an extension or execution adapter.
import { spawnSync } from 'node:child_process';
const repo = process.argv[2]; const commit = process.argv[3];
const git = '/Library/Developer/CommandLineTools/usr/bin/git';
const args = ['--git-dir', `${repo}/.git`, '--work-tree', repo, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'protocol.allow=never', '-C', repo, '-c', 'protocol.allow=never', 'rev-parse', '--verify', `${commit}^{commit}`];
const env = { PATH: '/Library/Developer/CommandLineTools/usr/bin', HOME: repo, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0' };
const result = spawnSync(git, args, { env, shell: false, encoding: 'utf8', timeout: 5000, maxBuffer: 4096 });
console.log(JSON.stringify({ status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr, error: result.error?.code }));

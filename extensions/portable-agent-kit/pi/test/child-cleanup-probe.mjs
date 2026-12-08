// Owned synthetic waiting Git process; not an exposed action/adapter.
import { spawn } from 'node:child_process';
import { createChildTracker } from '../children.mjs';
const git = '/Library/Developer/CommandLineTools/usr/bin/git';
const tracker = createChildTracker(git);
const child = tracker.track(spawn(git, ['-C', process.cwd(), 'hash-object', '--stdin'], { shell: false, env: { PATH: '/Library/Developer/CommandLineTools/usr/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' }, stdio: ['pipe', 'pipe', 'pipe'] }));
child.stderr.on('data', () => {}); child.stdout.on('data', () => {});
process.once('SIGTERM', async () => { const cleanup = await tracker.terminate(); console.log('CLOSED ' + JSON.stringify({ pid: child.pid, ...cleanup })); process.exit(2); });
console.log('READY ' + JSON.stringify({ pid: child.pid }));

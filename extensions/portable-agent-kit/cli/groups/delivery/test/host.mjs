// Test-only executable host: trusted providers are supplied by code, never by the production CLI.
import path from 'node:path';
import { runCLI } from '../../../common/cli.mjs';
import { trusted } from '../../workspace/test/fixtures.mjs';
import { canonicalPath } from '../../../common/core.mjs';
import { cacheAuthority } from '../../workspace/test/cache-provider.mjs';
const [rootArg,base,...args]=process.argv.slice(2);const root=await canonicalPath(rootArg);
if(!path.basename(root).startsWith('agent-kit-owned-'))throw new Error('Disposable synthetic fixture required');
const f={root,base,repo:path.join(root,'repo'),output:path.join(root,'workspace'),prepared:path.join(root,'delivery'),cache:path.join(root,'cache'),taskFile:path.join(root,'task.json'),manifest:path.join(root,'workspace.json'),candidateFile:path.join(root,'candidate.json')};
process.exitCode=await runCLI(args,{adapters:args.includes('--cache-root')?cacheAuthority(f):trusted(f)});

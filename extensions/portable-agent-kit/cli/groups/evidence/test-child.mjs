// Test executable only. It is not a production adapter-loading capability.
import { runCLI } from '../../common/cli.mjs';
import { providers, runtimeProvider } from './test-fixtures.mjs';
import { canonicalPath } from '../../common/core.mjs';
const root = await canonicalPath(process.argv[2]);
process.exitCode = await runCLI(process.argv.slice(3), { adapters: providers(root, { runtime: runtimeProvider() }) });

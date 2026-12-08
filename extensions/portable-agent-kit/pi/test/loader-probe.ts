// Test-only CLI command; no provider, model request, tool activation or host setting writes.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
export default function (pi: ExtensionAPI) {
  pi.registerCommand('agentkit-loader-smoke', {
    description: 'Print registration metadata for disposable offline validation only',
    async handler(_args, ctx) {
      const tools = pi.getAllTools().filter(tool => tool.name.startsWith('agentkit_'));
      const active = pi.getActiveTools().filter(name => name.startsWith('agentkit_'));
      console.log('AGENTKIT_LOADER_SMOKE ' + JSON.stringify({ cwd: ctx.cwd, trusted: ctx.isProjectTrusted(), active, tools: tools.map(tool => ({ name: tool.name, exposure: tool.exposure, parameters: tool.parameters, sourceInfo: tool.sourceInfo })) }));
    }
  });
}

// Test-only metadata command. Never invokes a skill prompt, model, domain tool or provider.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
export default function (pi: ExtensionAPI) {
  pi.registerCommand('agentkit-skill-discovery-smoke', {
    description: 'Inspect actual loaded skills and tool visibility for isolated offline tests',
    async handler(_args, ctx) {
      console.log('AGENTKIT_SKILL_DISCOVERY ' + JSON.stringify({
        trusted: ctx.isProjectTrusted(),
        skills: pi.getCommands().filter(command => command.source === 'skill'),
        active: pi.getActiveTools(),
        tools: pi.getAllTools().map(tool => ({ name: tool.name, exposure: tool.exposure, actions: tool.parameters.anyOf?.map(branch => branch.properties.action.const) }))
      }));
    }
  });
}

import type { JsonValue, ResolvedSources } from '@ovh/core/contracts';
import { environment } from './runtime';

/** Read-only structural subset of ResolvedSources, owned by the tools increment. */
export interface AgentSources {
  readonly instructions: readonly Pick<ResolvedSources['instructions'][number], 'path' | 'text'>[];
  readonly skills: readonly Pick<ResolvedSources['skills'][number], 'path'>[];
  readonly mcpServers: readonly Pick<ResolvedSources['mcpServers'][number], 'name' | 'config'>[];
}
export function sourceServers(servers: AgentSources['mcpServers']): JsonValue[] {
  // OVH keeps the sign-in of an OAuth server, so an agent could only fail to start it.
  return servers
    .filter(({ config }) => !config.oauth)
    .map(({ name, config }) => {
      if (config.enabled_tools?.length || config.disabled_tools?.length)
        throw new Error('ACP declarations cannot preserve MCP tool filters');
      if (config.transport === 'stdio' && config.command)
        return {
          name,
          command: config.command,
          args: config.args ?? [],
          env: (config.env_vars ?? []).map((key) => ({
            name: key,
            value: requiredEnvironment(key),
          })),
        };
      if (config.transport === 'http' && config.url)
        return {
          type: 'http',
          name,
          url: config.url,
          headers: config.bearer_token_env_var
            ? [
                {
                  name: 'Authorization',
                  value: 'Bearer ' + requiredEnvironment(config.bearer_token_env_var),
                },
              ]
            : [],
        };
      throw new Error('Unsupported ACP MCP source');
    });
}
function requiredEnvironment(name: string): string {
  const value = environment(name);
  if (!value) throw new Error('Agent MCP environment variable missing');
  return value;
}

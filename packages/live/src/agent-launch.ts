import type { AgentLaunch } from '@ovh/core/contracts';

type Environment = Record<string, string | undefined>;
interface LaunchSources {
  readRule(path: string): string;
  skillPath(path: string): string;
}

function launchConfig(
  launch: AgentLaunch,
  sources: LaunchSources,
  workspaceTrusted: boolean,
): object {
  const developer_instructions = launch.translate_sources
    ? (launch.ruleText ?? launch.rules.map((path) => sources.readRule(path)).join('\n\n'))
    : '';
  return {
    ...(workspaceTrusted ? { projects: { [launch.cwd]: { trust_level: 'trusted' } } } : {}),
    ...(launch.harness_model ? { model: launch.harness_model } : {}),
    ...(launch.translate_sources
      ? {
          developer_instructions,
          skills: {
            config: launch.skills.map((path) => ({
              path: sources.skillPath(path),
              enabled: true,
            })),
          },
        }
      : {}),
  };
}

export function agentLaunchEnvironment(
  launch: AgentLaunch,
  env: Environment,
  inherited: Readonly<Environment>,
  sources: LaunchSources,
  workspaceTrusted = false,
): Environment {
  // Direct port callers use Codex native discovery unless translation is explicit.
  const launcher = launch.launcher ?? 'codex';
  const codex = launcher === 'codex';
  if (launch.harness_model && !codex && launcher !== 'claude-code')
    throw new Error('Model mapping requires a known harness; use args or env for other agents');
  const names = [
    'USER',
    'LOGNAME',
    'SHELL',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'CLAUDE_CONFIG_DIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'ComSpec',
    'PATHEXT',
    'TEMP',
    'TMP',
    ...(codex ? ['CODEX_HOME', 'CODEX_PATH'] : []),
    ...(launch.env_allow ?? []),
  ];
  for (const key of names) {
    assertEnvironmentName(key);
    if (inherited[key] !== undefined) env[key] = inherited[key];
  }
  for (const [name, value] of Object.entries(launch.env ?? {})) {
    assertEnvironmentName(name);
    env[name] = value;
  }
  if (launch.harness_model && launcher === 'claude-code')
    env['ANTHROPIC_MODEL'] = launch.harness_model;
  if (codex) codexEnvironment(env, launch, sources, workspaceTrusted);
  return env;
}

function codexEnvironment(
  env: Environment,
  launch: AgentLaunch,
  sources: LaunchSources,
  workspaceTrusted: boolean,
): void {
  if (workspaceTrusted || launch.translate_sources || launch.harness_model)
    env['CODEX_CONFIG'] = JSON.stringify(launchConfig(launch, sources, workspaceTrusted));
}

function assertEnvironmentName(name: string): void {
  if (/^OVH_|^CODEX_CONFIG$/i.test(name)) throw new Error('Reserved agent environment name');
}

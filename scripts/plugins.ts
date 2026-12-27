/**
 * One source for two programs. `skills/` is the root of the `ovh` package and `skills-sessions/`
 * that of the `ovh-sessions` package: Claude Code takes what the marketplace entry names, Codex
 * installs from the same marketplace and reads the manifest in the root. No package holds a token.
 */
const url = 'http://127.0.0.1:7878/mcp';
const description =
  'Connect your coding agent to Open Voice Harness: its MCP server and the skills to set it up and diagnose it.';
const sessions = {
  name: 'ovh-sessions',
  description:
    'Let a running coding session take the tasks that wait for it in Open Voice Harness. Needs the ovh package.',
};
/** Also the command that lets a session take tasks. */
const takeSkill = 'ovh-take';
const json = (value: object) => JSON.stringify(value, null, 2) + '\n';

interface Program {
  /** How the program calls the MCP server of the ovh package. */
  server: string;
  /** Names of its hook input fields. A program that lacks one must not name it. */
  turn: string;
  start: Record<string, string>;
  end: Record<string, string>;
}
const claude: Program = {
  server: 'plugin:ovh:ovh',
  turn: 'prompt_id',
  // Claude Code starts a turn of its own when background work ends.
  start: { automatic: '<task-notification>' },
  // Additional context goes on without the label "hook reported a problem".
  end: { background: '${background_tasks}', context_event: 'Stop' },
};
const codex: Program = { server: 'ovh', turn: 'turn_id', start: {}, end: {} };

/** The hooks call one tool of OVH and pass their input on. There is no script. */
function hooks({ server, turn, start, end }: Program): string {
  const call = (event: string, text: string, more: Record<string, string>) => [
    {
      hooks: [
        {
          type: 'mcp_tool',
          server,
          tool: 'agent_turn',
          input: {
            event,
            holder: '${session_id}',
            turn: `\${${turn}}`,
            text: `\${${text}}`,
            ...more,
          },
          // Each turn waits this long for an OVH that accepts a connection and never answers.
          timeout: 3,
        },
      ],
    },
  ];
  return json({
    hooks: {
      UserPromptSubmit: call('start', 'prompt', { take: takeSkill, ...start }),
      Stop: call('end', 'last_assistant_message', end),
    },
  });
}

export async function pluginManifests(
  output: (path: string, value: string) => Promise<void>,
): Promise<void> {
  const { version } = (await Bun.file('package.json').json()) as { version: string };
  const meta = { name: 'ovh', version, description, license: 'MIT' };
  const skills = [...new Bun.Glob('*/SKILL.md').scanSync('skills')]
    .map((path) => './' + path.split('/')[0]!)
    .sort();
  await output(
    '.claude-plugin/marketplace.json',
    json({
      $schema: 'https://json.schemastore.org/claude-code-marketplace.json',
      name: 'open-voice-harness',
      owner: { name: 'Open Voice Harness maintainers' },
      description,
      plugins: [
        {
          ...meta,
          source: './skills',
          strict: false,
          skills,
          userConfig: {
            // Optional on purpose: Claude Code drops a server with a missing required value without
            // a word. An empty token connects, fails with HTTP 401 and is shown as failed.
            token: {
              type: 'string',
              title: 'OVH sender token',
              description:
                'From OVH Settings > Agents or `ovh token create <name>`. Without it the connection fails with HTTP 401.',
              sensitive: true,
              required: false,
            },
            url: {
              type: 'string',
              title: 'OVH MCP address',
              description: 'Change it only if OVH does not run at the default address.',
              default: url,
              required: false,
            },
          },
          mcpServers: {
            ovh: {
              type: 'http',
              url: '${user_config.url}',
              headers: { Authorization: 'Bearer ${user_config.token}' },
            },
          },
        },
        {
          ...meta,
          ...sessions,
          source: './skills-sessions',
          strict: false,
          skills: ['./' + takeSkill],
        },
      ],
    }),
  );
  // Claude Code reads hooks/hooks.json of the root; the manifest points Codex to its own file.
  await output('skills-sessions/hooks/hooks.json', hooks(claude));
  await output('skills-sessions/codex-hooks.json', hooks(codex));
  await output(
    'skills-sessions/.codex-plugin/plugin.json',
    json({ ...meta, ...sessions, skills: ['./' + takeSkill], hooks: './codex-hooks.json' }),
  );
  await output(
    'skills/.codex-plugin/plugin.json',
    json({
      ...meta,
      // Codex lists no skill for './', so every skill folder is named.
      skills,
      mcpServers: { ovh: { url, bearer_token_env_var: 'OVH_SENDER_TOKEN' } },
    }),
  );
}

/**
 * One source, two packages. `skills/` is the plugin root of both: Claude Code takes everything from
 * the marketplace entry, Codex installs from the same marketplace and reads the manifest beside the
 * skills. Neither package holds a token.
 */
const url = 'http://127.0.0.1:7878/mcp';
const description =
  'Connect your coding agent to Open Voice Harness: its MCP server and the skills to set it up and diagnose it.';
const json = (value: object) => JSON.stringify(value, null, 2) + '\n';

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
      ],
    }),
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

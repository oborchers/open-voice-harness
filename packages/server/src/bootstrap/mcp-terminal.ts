import { McpClient } from '@ovh/tools';
import { openBrowser } from '../platform/browser-open';
import { mcpRuntime, removeMcpGrant } from '../platform/mcp-runtime';
import { configuration, type LaunchOptions } from './configuration';
import { mcpSources } from './mcp-sources';

export async function listMcp(options: LaunchOptions) {
  const loaded = configuration(options);
  const { servers, diagnostics } = mcpSources(loaded);
  const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`);
  return {
    diagnostics,
    servers: await Promise.all(
      servers.map(async (source) => {
        const { name, config } = source;
        if (config.transport === 'stdio')
          return { name, transport: 'stdio', status: config.command ? 'ok' : 'error' };
        if (config.transport !== 'http') return { name, transport: 'unsupported', status: 'error' };
        const client = new McpClient(source, runtime, () => {});
        try {
          return { name, transport: 'http', status: await client.probe(AbortSignal.timeout(5000)) };
        } finally {
          client.close();
        }
      }),
    ),
  };
}

export async function loginMcp(options: LaunchOptions, name: string, open: boolean): Promise<void> {
  const loaded = configuration(options);
  const { servers } = mcpSources(loaded);
  const source = servers.find((server) => server.name === name);
  if (!source) throw new Error('MCP server not found. Run ovh mcp list with the same home.');
  const client = new McpClient(source, mcpRuntime(loaded.cwd, `${loaded.home}/state`), () => {});
  try {
    const login = await client.login();
    if (login.status !== 'needs auth')
      throw new Error(
        login.status === 'unavailable'
          ? 'MCP login requires an HTTP server configured with oauth = true.'
          : 'Could not start OAuth. Check server discovery, client registration and loopback settings.',
      );
    if (open) await openBrowser(login.authorizationUrl);
    else console.log(`Open this URL to sign in: ${login.authorizationUrl}`);
    if (!(await login.completion))
      throw new Error('OAuth did not complete. Check the browser and retry ovh mcp login.');
  } finally {
    client.close();
  }
}

export function logoutMcp(options: LaunchOptions, name: string): void {
  const { home } = configuration(options);
  removeMcpGrant(`${home}/state`, name);
}

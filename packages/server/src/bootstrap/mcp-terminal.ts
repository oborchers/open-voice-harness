import { McpClient } from '@ovh/tools';
import type { McpLogin } from '@ovh/tools';
import { terminalInput, interactiveTerminal } from '../platform/secret-input';
import { openBrowser } from '../platform/browser-open';
import { mcpRuntime, removeMcpGrant } from '../platform/mcp-runtime';
import { mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';
import { configuration, type LaunchOptions } from './configuration';
import { probeMcp } from './mcp-account';
import { mcpSources } from './mcp-sources';

export async function listMcp(options: LaunchOptions) {
  const loaded = configuration(options);
  const { servers, diagnostics } = mcpSources(loaded);
  const runtime = mcpRuntime(
    loaded.cwd,
    `${loaded.home}/state`,
    (name, message) => {
      diagnostics.push(`MCP ${JSON.stringify(name)}: ${message}`);
    },
    mcpGrantProbeWaitMs,
  );
  return {
    diagnostics,
    servers: await Promise.all(servers.map((source) => probeMcp(source, runtime))),
  };
}

export async function loginMcp(options: LaunchOptions, name: string, open: boolean): Promise<void> {
  const loaded = configuration(options);
  const { servers } = mcpSources(loaded);
  const source = servers.find((server) => server.name === name);
  if (!source) throw new Error('MCP server not found. Run ovh mcp list with the same home.');
  const client = new McpClient(source, mcpRuntime(loaded.cwd, `${loaded.home}/state`));
  try {
    const login = await client.login();
    if (login.status !== 'needs auth')
      throw new Error(
        login.status === 'unavailable'
          ? 'MCP login requires an HTTP server configured with oauth = true.'
          : 'Could not start OAuth. Check server discovery, client registration and loopback settings.',
      );
    if (!(await finishLogin(login, open)))
      throw new Error('OAuth did not complete. Check the browser and retry ovh mcp login.');
  } finally {
    client.close();
  }
}

async function finishLogin(login: Extract<McpLogin, { status: 'needs auth' }>, open: boolean) {
  if (open) {
    await openBrowser(login.authorizationUrl);
    return login.completion;
  }
  console.log(`Open this URL to sign in: ${login.authorizationUrl}`);
  if (!interactiveTerminal()) return login.completion;
  const controller = new AbortController();
  const pasted = terminalInput(
    'If the browser cannot reach OVH, paste the full callback URL: ',
    false,
    undefined,
    controller.signal,
  ).then(async (value) => {
    if (await login.acceptRedirect(value.trim())) return true;
    throw new Error('OAuth callback was rejected. Check the link and retry ovh mcp login.');
  });
  try {
    return await Promise.race([login.completion, pasted]);
  } finally {
    controller.abort();
  }
}

export function logoutMcp(options: LaunchOptions, name: string): Promise<void> {
  const { home } = configuration(options);
  return removeMcpGrant(`${home}/state`, name);
}

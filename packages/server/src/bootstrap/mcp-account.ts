import { McpClient } from '@ovh/tools';
import type { McpServerStatus, McpSource } from '@ovh/core/contracts';
import { mcpRuntime } from '../platform/mcp-runtime';

type Runtime = ReturnType<typeof mcpRuntime>;

export async function probeMcp(source: McpSource, runtime: Runtime) {
  const { name, config } = source;
  if (config.transport === 'stdio')
    return { name, transport: 'stdio', status: config.command ? 'ok' : 'error' } as const;
  if (config.transport !== 'http')
    return { name, transport: 'unsupported', status: 'error' } as const;
  const client = new McpClient(source, runtime);
  try {
    const status = await client.probe(AbortSignal.timeout(5000));
    return { name, transport: 'http', status } as const;
  } finally {
    client.close();
  }
}

export async function accountStatus(
  source: McpSource,
  runtime: Runtime,
  display: Pick<McpServerStatus, 'sourcePath' | 'selected'>,
): Promise<McpServerStatus> {
  const status = await probeMcp(source, runtime);
  const oauth = status.transport === 'http' && source.config.oauth === true;
  const grant = oauth ? new McpClient(source, runtime).grantStatus() : undefined;
  return { ...status, ...display, oauth, signedIn: false, ...grant };
}

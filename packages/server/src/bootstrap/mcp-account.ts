import { McpClient } from '@ovh/tools';
import type { McpObservation, McpServerStatus, McpSource } from '@ovh/core/contracts';
import { mcpRuntime } from '../platform/mcp-runtime';

type Runtime = ReturnType<typeof mcpRuntime>;
/** Receives the evidence of a status check, which uses its own short-lived client. */
export type ProbeSink = (event: McpObservation) => void;

export async function probeMcp(
  source: McpSource,
  runtime: Runtime,
  signal = AbortSignal.timeout(5000),
  record?: ProbeSink,
) {
  const { name, config } = source;
  if (config.transport === 'stdio')
    return { name, transport: 'stdio', status: config.command ? 'ok' : 'error' } as const;
  if (config.transport !== 'http')
    return { name, transport: 'unsupported', status: 'error' } as const;
  const client = new McpClient(source, record ? { ...runtime, observe: record } : runtime);
  try {
    const status = await client.probe(signal);
    return { name, transport: 'http', status } as const;
  } finally {
    client.close();
  }
}

export async function accountStatus(
  source: McpSource,
  runtime: Runtime,
  display: Pick<McpServerStatus, 'sourcePath' | 'selected'>,
  snapshot?: { status: string | undefined },
  record?: ProbeSink,
): Promise<McpServerStatus> {
  const { name, config } = source;
  const transport: McpServerStatus['transport'] =
    config.transport === 'http' || config.transport === 'stdio' ? config.transport : 'unsupported';
  const state = snapshot?.status;
  const status = snapshot
    ? {
        name,
        transport,
        status:
          state === 'needs auth'
            ? ('needs auth' as const)
            : state === 'unavailable' || transport === 'unsupported'
              ? ('error' as const)
              : ('ok' as const),
      }
    : await probeMcp(source, runtime, undefined, record);
  const oauth = status.transport === 'http' && source.config.oauth === true;
  const grant = oauth ? new McpClient(source, runtime).grantStatus() : undefined;
  const checked = snapshot ? state !== undefined && state !== 'idle' : transport === 'http';
  return { ...status, ...display, checked, oauth, signedIn: false, ...grant };
}

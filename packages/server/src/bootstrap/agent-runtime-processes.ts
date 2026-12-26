import { agentLaunchEnvironment } from '@ovh/live';
import type { Store } from '@ovh/core';
import type { AgentProcess, SessionId } from '@ovh/core/contracts';
import { AgentProcesses } from '../platform/agent-process';
import type { AgentKeys } from './agent-keys';

interface ProcessPorts {
  store: Store;
  sessionId: SessionId;
  trustedAgentFolders?: ReadonlySet<string>;
  adapters: { processes?: AgentProcess; keys?: AgentKeys };
}

/** The agent processes of one runtime, with their launch environment and keys. */
export function runtimeProcesses(
  ports: ProcessPorts,
  { closed, names }: { closed: () => boolean; names: ReadonlyMap<string, string> },
  limit = 4,
) {
  const { store, sessionId } = ports;
  return (
    ports.adapters.processes ??
    new AgentProcesses(
      (launch, env, inherited, sources) =>
        agentLaunchEnvironment(
          launch,
          env,
          inherited,
          sources,
          ports.trustedAgentFolders?.has(launch.cwd) ?? false,
        ),
      {
        limit,
        secrets: (launch) =>
          ports.adapters.keys?.resolve(names.get(launch.agentId)!, launch.env_secrets),
        onProcess: (pid, event, { stderr, ...exit }) => {
          if (closed()) return;
          if (event === 'started') store.recordEvent(sessionId, 'agent.process.started', { pid });
          else
            store.diagnostic(sessionId, 'agent.process.closed', { pid, ...exit }, 'stderr', stderr);
        },
      },
    )
  );
}

import type { AgentLaunch, AgentProcess, JsonValue, Scheduler } from '@ovh/core/contracts';
import {
  AcpSettings,
  initializeParams,
  sessionRefused,
  sessionSetup,
  type AcpOptions,
} from './acp-session';
import { AgentRpc, object, text } from './rpc';

/** Stands in for a start limit that is turned off, so a silent agent cannot keep a process. */
const fallbackTimeoutMs = 120_000;
const deleteTimeoutMs = 10_000;
/** How long an abandoned read still waits for its session ID, so that it can delete the session. */
const lingerMs = 5000;

/** Rejects once the reader has left, after the given time. */
function left(abandoned: AbortSignal, scheduler: Scheduler, afterMs: number): Promise<never> {
  const gone = new Promise<never>((_, reject) => {
    const leave = () => scheduler.after(afterMs, () => reject(new Error('Read abandoned')));
    if (abandoned.aborted) leave();
    else abandoned.addEventListener('abort', leave, { once: true });
  });
  // Only the step that is waiting reports it.
  gone.catch(() => {});
  return gone;
}

/**
 * Reads what an agent offers: a process of its own, one session without a prompt, then the
 * session is deleted where the agent can do that and the process ends. An agent such as
 * OpenCode otherwise makes the model of a leftover session its user's default.
 */
export async function readAcpOptions(
  ports: { process: AgentProcess; scheduler: Scheduler },
  input: AgentLaunch,
  model: string | undefined,
  abandoned: AbortSignal,
): Promise<AcpOptions> {
  const timeout = input.startTimeoutMs || fallbackTimeoutMs;
  let session = '';
  const gone = left(abandoned, ports.scheduler, 0);
  const settings = new AcpSettings(
    (method, params, observe) => {
      abandoned.throwIfAborted();
      return rpc.request(method, { sessionId: session, ...params }, timeout, observe);
    },
    () => {},
    (ms, run) => ports.scheduler.after(ms, run),
  );
  const rpc: AgentRpc = new AgentRpc((method, params, id) => {
    const value = object(params);
    if (id !== undefined) rpc.unsupported(id);
    else if (method === 'session/update' && value['sessionId'] === session)
      settings.update(object(value['update']));
  }, ports.scheduler);
  const channel = await ports.process.open(input, {
    abandoned: () => abandoned.aborted,
    line: (line) => {
      try {
        rpc.receive(line);
      } catch {
        rpc.close();
      }
    },
    lost: () => rpc.close(),
  });
  let removable = false;
  try {
    rpc.connect(channel);
    abandoned.throwIfAborted();
    const init = object(
      await Promise.race([rpc.request('initialize', initializeParams, timeout), gone]),
    );
    if (init['protocolVersion'] !== 1) throw new Error('Unsupported ACP revision');
    const capabilities = object(init['agentCapabilities']);
    removable = Boolean(object(capabilities['sessionCapabilities'])['delete']);
    abandoned.throwIfAborted();
    // No MCP server has to start to list models.
    const { method, params } = sessionSetup({ ...input, mcpServers: [] }, capabilities);
    const created = rpc
      .request(method, params, timeout, (result: JsonValue) => {
        session = text(object(result)['sessionId']);
        settings.ready(object(result));
      })
      .catch((error: unknown) => {
        throw sessionRefused(error);
      });
    await Promise.race([created, removable ? left(abandoned, ports.scheduler, lingerMs) : gone]);
    abandoned.throwIfAborted();
    // A task without a named or saved model runs the one of the profile: read its levels.
    return await Promise.race([settings.options(model ?? input.acpSession?.model), gone]);
  } finally {
    if (session && removable)
      await rpc.request('session/delete', { sessionId: session }, deleteTimeoutMs).catch(() => {});
    rpc.close();
    channel.close();
    // The next read may only start once this process has given up its place.
    await channel.closed;
  }
}

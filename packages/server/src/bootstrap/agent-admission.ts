import { AcpAdmission } from '@ovh/agents';
import type { Store } from '@ovh/core';
import type { AgentSubmission, RuntimeConfig, SessionId } from '@ovh/core/contracts';

/** Relay lifetime callbacks release calls even when no session.voice event is written. */
export function agentAdmission(store: Store, profile: RuntimeConfig['profile']) {
  const admission = new AcpAdmission(profile.agent_process_limit ?? 4);
  const calls = new Set<string>();
  let closed = false;
  const voice = (id: SessionId, active: boolean) => {
    if (closed) return;
    if (active) calls.add(id);
    else calls.delete(id);
    admission.drain();
  };
  const unsubscribe = store.subscribe((event) => {
    if (event.type === 'connection.client') voice(event.sessionId, true);
    if (event.type === 'session.voice') {
      const state = store.snapshot(event.sessionId).session.state;
      if (!['live', 'client_away'].includes(state)) voice(event.sessionId, false);
    }
  });
  return {
    voice,
    close: () => {
      closed = true;
      unsubscribe();
    },
    admission,
    ready: (input: AgentSubmission) => {
      const record = store.record(input.taskId);
      const external =
        record?.data &&
        typeof record.data === 'object' &&
        !Array.isArray(record.data) &&
        record.data['requester'];
      return !closed && (!external || !profile.agent_jobs?.require_idle_voice || calls.size === 0);
    },
  };
}

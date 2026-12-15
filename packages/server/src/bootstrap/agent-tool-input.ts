import type { AgentAcceptance, JsonValue, SessionId } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';

export function agentToolInput(
  store: Store,
  session: SessionId,
  preferred: { name: string | null } | undefined,
) {
  return (name: string, input: JsonValue): JsonValue => {
    if (name !== 'agent_submit' && name !== 'agent_working_folder') return input;
    if (!input || typeof input !== 'object' || Array.isArray(input) || input['agent'] !== null)
      return input;
    if (typeof input['resume_task_id'] === 'string') return input;
    const agent = acceptedAgent(store, session, input['idempotency_key']) ?? preferred?.name;
    return agent == null ? input : { ...input, agent };
  };
}

function acceptedAgent(store: Store, session: SessionId, key: JsonValue | undefined) {
  if (typeof key !== 'string') return;
  const prior = store.idempotentResult<AgentAcceptance>(`agent:${session}`, key);
  const task = prior && store.record(prior.taskId);
  if (task && 'conversationId' in task) return task.data.agent;
}

import { parseId } from './contracts';
import type { AgentBackend, ConversationId, EffectGuarantee, SessionId } from './contracts';

/** Each session has a corresponding conversation ID. */
export function conversationId(sessionId: SessionId): ConversationId {
  return parseId('conv', sessionId.replace(/^ses_/, 'conv_'));
}

/** A short stable fallback, never a generated summary of the task prompt. */
export function taskTitle(title: string | undefined, agent: string): string {
  return (title?.trim() || agent).slice(0, 120);
}

export function prepareAgentSubmission(backend: AgentBackend): AgentBackend['submit'] {
  return backend.prepareSubmission?.() ?? ((input) => backend.submit(input));
}

/** Unknown capabilities are opaque. A profile must explicitly request a stronger minimum. */
export function requireEffectGuarantee(
  actual: EffectGuarantee = 'opaque',
  minimum: EffectGuarantee = 'opaque',
): void {
  const rank = { opaque: 0, observed: 1, gated: 2 };
  if (rank[actual] < rank[minimum])
    throw new Error('Backend effect guarantee below profile minimum');
}

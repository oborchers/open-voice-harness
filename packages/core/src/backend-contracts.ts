import { parseId } from './contracts';
import type { ConversationId, EffectGuarantee, SessionId } from './contracts';

/** Legacy sessions map deterministically without rewriting old rows. */
export function conversationId(sessionId: SessionId): ConversationId {
  return parseId('conv', sessionId.replace(/^ses_/, 'conv_'));
}

/** A short stable fallback, never a generated summary of the task prompt. */
export function taskTitle(title: string | undefined, agent: string): string {
  return (title?.trim() || agent).slice(0, 120);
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

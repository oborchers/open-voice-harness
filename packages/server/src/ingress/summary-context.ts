import { internalEnvelope, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { ExternalEnvelope, HistoryItem, SessionId, RuntimeConfig } from '@ovh/core/contracts';

export function summaryBrief(
  store: Store,
  id: SessionId,
  prefix: string,
): ExternalEnvelope | undefined {
  const memory = store.conversation.read(id);
  const summary = memory.summary;
  if (!summary?.conversation && !summary?.important) return;
  return internalEnvelope({
    id: `summary_${memory.through}`,
    time: memory.asOf!,
    text: `${prefix}\n${JSON.stringify({
      summary_as_of: memory.asOf,
      journal_truncated: memory.journalTruncated,
      stale: memory.stale || store.conversation.hasPending(id),
      summary: { conversation: summary.conversation, Wichtig: summary.important },
    })}`,
  });
}

export function restoration(store: Store, id: SessionId, profile: RuntimeConfig['profile']) {
  const entries = store.conversations.voiceHistory(id);
  const history: HistoryItem[] = [];
  const agentResults = [];
  const externalMessages = [];
  for (const entry of entries) {
    if (entry.role === 'agent') {
      if (entry.messageId) {
        const quote = store.conversations.modelHistory.historyMessage(
          id,
          entry.messageId,
          entry.text,
          'restored',
        );
        if (quote) externalMessages.push(quote);
      } else agentResults.push({ taskId: entry.taskId, text: entry.text });
      continue;
    }
    const previous = history.at(-1);
    if (previous?.role === entry.role) previous.text += entry.text;
    else history.push({ role: entry.role, text: entry.text });
  }
  const summary = summaryBrief(store, id, profile.strings['summary_context'] ?? '');
  const contextRenewalRatio = profile.recovery?.contextRenewalRatio;
  return {
    history,
    ...(contextRenewalRatio === undefined ? {} : { contextRenewalRatio }),
    historyBoundary: profileText(profile.strings['history_boundary'] ?? ''),
    ...(agentResults.length + externalMessages.length > 0 && {
      historyBrief: internalEnvelope({
        id: `conversation_${id}`,
        time: new Date(store.voice.now()).toISOString(),
        text: JSON.stringify({
          agentResults,
          ...(externalMessages.length && { externalMessages }),
        }),
      }),
    }),
    ...(summary ? { summaryBrief: summary } : {}),
  };
}

import {
  compactConversation,
  internalEnvelope,
  compactHistory,
  profileText,
  compactState,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import type { ExternalEnvelope, SessionId, RuntimeConfig } from '@ovh/core/contracts';

/** JSON escaping remains intact. Content limits do not silently shrink serialized prose. */
export function summaryBrief(
  store: Store,
  id: SessionId,
  prefix: string,
  maxCharacters = 6000,
): ExternalEnvelope | undefined {
  const memory = store.conversation.read(id);
  if (!memory.summary) return;
  const summary = compactConversation(memory.summary, maxCharacters);
  if (!summary.conversation && !summary.important) return;
  return internalEnvelope({
    id: `summary_${memory.through}`,
    time: memory.asOf!,
    text: `${prefix.slice(0, 200)}\n${JSON.stringify({
      summary_as_of: memory.asOf,
      journal_truncated: memory.journalTruncated,
      stale: memory.stale || store.conversation.hasPending(id),
      summary: { conversation: summary.conversation, Wichtig: summary.important },
    })}`,
  });
}

/** Put critical details and the latest situation near the provider's retained history tail. */
export function summaryBridge(
  store: Store,
  id: SessionId,
  prefix: string,
): ExternalEnvelope | undefined {
  const memory = store.conversation.read(id);
  if (!memory.summary) return;
  const summary = compactConversation(
    {
      conversation: Array.from(memory.summary.conversation).slice(-350).join(''),
      important: compactConversation({ conversation: '', important: memory.summary.important }, 750)
        .important,
    },
    1100,
  );
  if (!summary.conversation && !summary.important) return;
  const data = {
    summary_as_of: memory.asOf,
    stale: memory.stale || store.conversation.hasPending(id),
    Wichtig: summary.important,
    current: summary.conversation,
  };
  // Escaped control characters can expand JSON. Reduce content, never cut serialized JSON.
  while (prefix.slice(0, 100).length + 1 + JSON.stringify(data).length > 1500) {
    if (data.current) data.current = Array.from(data.current).slice(16).join('');
    else data.Wichtig = Array.from(data.Wichtig).slice(0, -16).join('');
  }
  return internalEnvelope({
    id: `bridge_${memory.through}`,
    time: memory.asOf!,
    text: `${prefix.slice(0, 100)}\n${JSON.stringify(data)}`,
  });
}

export function restoration(store: Store, id: SessionId, profile: RuntimeConfig['profile']) {
  const entries = store.conversations.history(id);
  const transcript: import('@ovh/core/contracts').HistoryItem[] = [];
  for (const entry of entries) {
    if (entry.role === 'agent') continue;
    const previous = transcript.at(-1);
    if (previous?.role === entry.role) previous.text += entry.text;
    else transcript.push({ role: entry.role, text: entry.text });
  }
  const history = transcript.length ? transcript : store.voice.history(id);
  const restored = compactHistory(history, new Date(store.voice.now()).toISOString());
  const results = entries.filter((entry) => entry.role === 'agent');
  if (results.length)
    restored.historyBrief = internalEnvelope({
      id: `conversation_${id}`,
      time: new Date(store.voice.now()).toISOString(),
      text: JSON.stringify({
        history: restored.historyBrief?.text,
        agentResults: compactState(
          { results: results.map((entry) => ({ taskId: entry.taskId, text: entry.text })) },
          6000,
        ),
      }),
    });
  const summary = summaryBrief(
    store,
    id,
    profile.strings['summary_context'] ?? '',
    profile.summary?.maxCharacters ?? 6000,
  );
  return {
    ...restored,
    historyBoundary: profileText(profile.strings['history_boundary'] ?? ''),
    ...(summary ? { summaryBrief: summary } : {}),
  };
}

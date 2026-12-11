import { internalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { ExternalEnvelope, SessionId } from '@ovh/core/contracts';

/** JSON escaping remains intact when fields are reduced to fit the restoration budget. */
export function summaryBrief(
  store: Store,
  id: SessionId,
  prefix: string,
  pressure = false,
): ExternalEnvelope | undefined {
  const memory = store.conversation.read(id);
  if (!memory.summary) return;
  const fields = pressure
    ? (['decisions', 'openPoints'] as const)
    : (['topics', 'decisions', 'openPoints', 'names', 'numbers'] as const);
  if (!fields.some((key) => memory.summary![key].length)) return;
  const summary = Object.fromEntries(
    fields.map((key) => [key, memory.summary![key].map((item) => item)]),
  );
  const data = {
    summary_as_of: memory.asOf,
    journal_truncated: memory.journalTruncated,
    stale: memory.stale || store.conversation.hasPending(id),
    summary,
  };
  const limit = pressure ? 1200 : 2800;
  const header = prefix.slice(0, 200);
  while (header.length + 1 + JSON.stringify(data).length > limit) {
    const longest = Object.values(summary)
      .flatMap((items) => items.map((item, index) => ({ items, item, index })))
      .sort((a, b) => b.item.length - a.item.length)[0]!;
    if (longest.item.length > 16)
      longest.items[longest.index] = longest.item.slice(0, longest.item.length - 8);
    else longest.items.splice(longest.index, 1);
  }
  return internalEnvelope({
    id: `summary_${memory.through}`,
    time: memory.asOf!,
    text: `${header}\n${JSON.stringify(data)}`,
  });
}

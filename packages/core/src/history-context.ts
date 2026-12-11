import { internalEnvelope } from './envelope';
import { textPage } from './contracts';
import type { HistoryItem, LiveConnect } from './contracts';

/** Older turns are quoted excerpts, never new instructions or fabricated summaries. */
export function compactHistory(
  history: HistoryItem[],
  time: string,
): Pick<LiveConnect, 'history' | 'historyBrief'> {
  if (history.length <= 64) return { history };
  const older = history.slice(0, -64);
  const retained = older.length > 100 ? [...older.slice(0, 50), ...older.slice(-50)] : older;
  const messages = retained.map((item) => {
    const text = textPage(item.text, 0, 80).text;
    return { role: item.role, text, remaining: item.text.length - text.length };
  });
  return {
    history: history.slice(-64),
    historyBrief: internalEnvelope({
      id: `history_${history.length}`,
      time,
      text: JSON.stringify({
        kind: 'conversation-history',
        total: older.length,
        omitted: older.length - retained.length,
        messages,
      }),
    }),
  };
}

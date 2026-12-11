import type { CompactionSummary, ConversationSummary } from './contracts';

/** Preserve important details first. Slice whole Unicode characters, never serialized JSON. */
export function compactConversation(
  summary: ConversationSummary,
  maxCharacters: number,
): CompactionSummary {
  const prose =
    'conversation' in summary
      ? summary
      : {
          conversation: [...summary.topics, ...summary.decisions].join('\n'),
          important: [...summary.openPoints, ...summary.names, ...summary.numbers].join('\n'),
        };
  const slice = (text: string, limit: number): string => {
    let result = '';
    for (const character of text) {
      if (result.length + character.length > limit) break;
      result += character;
    }
    return result;
  };
  const important = slice(prose.important, maxCharacters);
  return {
    conversation: Array.from(
      slice(Array.from(prose.conversation).reverse().join(''), maxCharacters - important.length),
    )
      .reverse()
      .join(''),
    important,
  };
}

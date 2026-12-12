import type { CompactionSummary } from './contracts';

/** Preserve important details first. Slice whole Unicode characters, never serialized JSON. */
export function compactConversation(
  summary: CompactionSummary,
  maxCharacters: number,
): CompactionSummary {
  const slice = (text: string, limit: number): string => {
    let result = '';
    for (const character of text) {
      if (result.length + character.length > limit) break;
      result += character;
    }
    return result;
  };
  const important = slice(summary.important, maxCharacters);
  return {
    conversation: Array.from(
      slice(Array.from(summary.conversation).reverse().join(''), maxCharacters - important.length),
    )
      .reverse()
      .join(''),
    important,
  };
}

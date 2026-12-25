/** One value an agent offers for a setting. */
export interface Offered {
  value: string;
  name: string;
}

export type ChoiceMatch =
  /** `exact` is false when the request named only some words of the offered value. */
  { value: string; exact: boolean } | { ambiguous: boolean; candidates: string[]; total: number };

/** Provider prefixes, as in "openai/gpt", "OpenAI: GPT", "OpenRouter / GPT". */
const prefixes = /\s*(?:\/|·|:\s)\s*/;
const shown = 5;

/** Words and version numbers, so "ChatGPT 6.2" and "gpt-6.2" read alike. */
function words(text: string): string[] {
  const spoken = text
    .toLowerCase()
    // The product name people say for the model family.
    .replace(/chat[\s-]?(gpt)/g, '$1')
    .replace(/\b(?:extra|x)[\s-]?high\b/g, 'xhigh')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(?<![\d.])(\d)-(\d)(?![\d.])/g, '$1.$2');
  return spoken.match(/\p{L}+|\d+(?:\.\d+)*/gu) ?? [];
}

const key = (parts: string[]) => [...parts].sort().join(' ');

/** Whether the request is the whole ID or name, apart from a provider prefix. */
function names(offered: Offered, wanted: string): boolean {
  return [offered.value, offered.name].some((text) => {
    const segments = text.split(prefixes);
    return segments.some((_, start) => key(words(segments.slice(start).join(' '))) === wanted);
  });
}

function carried(offered: Offered): Set<string> {
  return new Set([...words(offered.value), ...words(offered.name)]);
}

function unique(found: Offered[], exact: boolean): ChoiceMatch | undefined {
  if (!found.length) return;
  if (found.length === 1) return { value: found[0]!.value, exact };
  // Plain variants first: they carry the fewest words.
  const candidates = [...found]
    .sort((a, b) => carried(a).size - carried(b).size)
    .slice(0, shown)
    .map(({ value }) => value);
  return { ambiguous: true, candidates, total: found.length };
}

function nearest(offered: Offered[], parts: string[]): ChoiceMatch {
  const shared = (item: Offered) => {
    const own = carried(item);
    return parts.filter((part) => own.has(part)).length;
  };
  const candidates = offered
    .map((item) => ({ value: item.value, score: shared(item) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, shown)
    .map(({ value }) => value);
  return { ambiguous: false, candidates, total: offered.length };
}

/**
 * The offered value a spoken or typed request means: its ID, its name, or the same words and
 * version numbers. Only a single hit counts, so nothing is guessed.
 */
export function matchChoice(requested: string, offered: Offered[]): ChoiceMatch {
  const id = offered.find(({ value }) => value === requested);
  if (id) return { value: id.value, exact: true };
  const parts = words(requested);
  if (!parts.length) return nearest(offered, parts);
  const wanted = key(parts);
  return (
    unique(
      offered.filter(({ name }) => name === requested),
      true,
    ) ??
    unique(
      offered.filter((item) => names(item, wanted)),
      true,
    ) ??
    unique(
      offered.filter((item) => {
        const own = carried(item);
        return parts.every((part) => own.has(part));
      }),
      false,
    ) ??
    nearest(offered, parts)
  );
}

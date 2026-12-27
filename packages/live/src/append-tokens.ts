/**
 * The offline token count that GPT-Live appends and the instruction budgets of both providers use.
 */
import type * as Tokenizer from 'gpt-tokenizer/encoding/o200k_base';

const encodingOptions = { disallowedSpecial: new Set<string>() };

/** A counter that loads its vocabulary on `preload`, before a provider connection opens. */
export function appendTokenizer() {
  let tokenizer: typeof Tokenizer | undefined;
  const loaded = () => {
    if (!tokenizer) throw new Error('GPT append tokenizer has not been preloaded');
    return tokenizer;
  };
  return {
    preload: (): void => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      tokenizer ??= require('gpt-tokenizer/encoding/o200k_base') as typeof Tokenizer;
    },
    count: (payload: string): number => loaded().countTokens(payload, encodingOptions),
    within: (payload: string, limit: number): boolean =>
      loaded().isWithinTokenLimit(payload, limit, encodingOptions) !== false,
  };
}

export const {
  preload: preloadTokenizer,
  count: countAppendTokens,
  within: withinTokenLimit,
} = appendTokenizer();

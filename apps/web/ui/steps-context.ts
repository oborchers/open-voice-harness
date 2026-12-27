import { createContext } from 'react';
import type { BrowserEnv } from '../platform/browser';

/** Set around a shown text only, so a diagram stays code everywhere else. */
export const StepsContext = createContext<
  | {
      env: BrowserEnv;
      /** Where the block that draws starts in the text. */
      offset: number | undefined;
      step: number;
      /** When a sender last asked for this place, so the step plays again. */
      asked: string | undefined;
      go: (step: number) => void;
    }
  | undefined
>(undefined);

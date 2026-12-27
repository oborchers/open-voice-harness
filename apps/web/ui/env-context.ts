import { createContext } from 'react';
import type { BrowserEnv } from '../platform/browser';

/** The browser of the running app, for controls deep inside a text. */
export const EnvContext = createContext<BrowserEnv | undefined>(undefined);

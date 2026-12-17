/** What a reload needs to take its call back. The tab's session storage survives a reload and
 * dies with the tab, so closing the tab never leaves a token behind. */
const key = 'ovh.call.resume';

export interface CallResume {
  /** Without a token the entry is removed. */
  write(token?: string): void;
  /** The token, only when this page load is a reload; any other load discards it. */
  read(): string | undefined;
}

export const callResume: CallResume = {
  write(token) {
    try {
      if (token) sessionStorage.setItem(key, token);
      else sessionStorage.removeItem(key);
    } catch {
      // Storage can be unavailable. The call then ends with its tab, as before.
    }
  },
  read() {
    try {
      const token = sessionStorage.getItem(key);
      if (!token) return undefined;
      const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      if (entry?.type === 'reload') return token;
      sessionStorage.removeItem(key);
    } catch {
      // See write.
    }
    return undefined;
  },
};

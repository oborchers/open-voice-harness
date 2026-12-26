const mark = '[redacted]';

/** Replaces the exact values that an agent process was given in whatever it writes back. */
export function agentRedaction(values: readonly string[]) {
  // Longest first, so that a value containing another one goes as a whole.
  const secrets = [...values].filter(Boolean).sort((a, b) => b.length - a.length);
  const text = (value: string) =>
    secrets.reduce((result, secret) => result.replaceAll(secret, mark), value);
  const data = (value: unknown, seen: { changed: boolean }): unknown => {
    if (typeof value === 'string') {
      const clean = text(value);
      if (clean !== value) seen.changed = true;
      return clean;
    }
    if (Array.isArray(value)) return value.map((item) => data(item, seen));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [data(key, seen) as string, data(item, seen)]),
    );
  };
  return {
    text,
    /** A protocol line is read as JSON first, so that an escaped spelling is found too. */
    line(line: string): string {
      if (!secrets.length) return line;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return text(line);
      }
      const seen = { changed: false };
      const clean = data(parsed, seen);
      return seen.changed || text(line) !== line ? JSON.stringify(clean) : line;
    },
  };
}

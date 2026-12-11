import { textPage } from './contracts';
/** Structured excerpts: never truncate serialized JSON or hide omitted entries. */
export function compactState(
  groups: { [key: string]: readonly unknown[] },
  maxChars = 8000,
): string {
  const entries = Object.fromEntries(
    Object.entries(groups).map(([name, values]) => [name, values.map((value) => excerpt(value))]),
  );
  const omitted = Object.fromEntries(Object.keys(groups).map((name) => [name, 0]));
  const totals = Object.fromEntries(
    Object.entries(groups).map(([name, values]) => [name, values.length]),
  );
  const summary = () => JSON.stringify({ entries, totals, omitted, excerpts: true });
  let result = summary();
  while (result.length > maxChars) {
    const largest = Object.keys(entries)
      .sort((a, b) => JSON.stringify(entries[b]).length - JSON.stringify(entries[a]).length)
      .find((name) => entries[name]!.length);
    if (!largest) break;
    entries[largest]!.shift();
    omitted[largest]!++;
    result = summary();
  }
  return result;
}
function excerpt(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = textPage(value, 0, 400).text;
    return text.length < value.length ? { text, remaining: value.length - text.length } : value;
  }
  if (Array.isArray(value)) return value.map(excerpt);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, excerpt(item)]));
  return value;
}

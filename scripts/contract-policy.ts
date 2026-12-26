export function oasdiffExceptions(source: string, merged: string): string {
  const consumed = new Set(merged.split('\n').map((line) => line.trim()));
  const active: string[] = [];
  for (const [index, raw] of source.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const location = `oasdiff exceptions line ${index + 1}`;
    const fields = /^([A-Z][A-Z0-9]*-[1-9]\d*)\s+(\S.*)$/.exec(line);
    if (!fields) throw new Error(`${location}: expected ticket ID and message`);
    // A merged entry is inert: the baseline already holds its change.
    if (!consumed.has(line)) active.push(fields[2]!);
  }
  return active.map((message) => message + '\n').join('');
}

export function assertCurrentSchema(source: string): void {
  if (/\bdeprecated\b/i.test(source))
    throw new Error('Runtime schema may not mark fields deprecated');
}

export function oasdiffExceptions(source: string, today: string): string {
  const active: string[] = [];
  for (const [index, raw] of source.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const location = `oasdiff exceptions line ${index + 1}`;
    const fields = /^([A-Z][A-Z0-9]*-[1-9]\d*)\s+(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(line);
    if (!fields) throw new Error(`${location}: expected ticket ID, UTC expiry date and message`);
    const ticket = fields[1]!;
    const date = fields[2]!;
    const expiry = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(expiry.getTime()) || expiry.toISOString().slice(0, 10) !== date)
      throw new Error(`${location}: invalid expiry date for ${ticket}`);
    if (date < today) throw new Error(`${location}: exception for ${ticket} expired on ${date}`);
    active.push(fields[3]!);
  }
  return active.map((message) => message + '\n').join('');
}

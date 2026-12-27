import type { Stage } from '../ingress/trace';

const pad = (value: number) => String(value).padStart(2, '0');
export function local(time: string): { day: string; clock: string } {
  const date = new Date(time);
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    clock: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
  };
}

export function moment(time: string, now: number): string {
  const { day, clock: at } = local(time);
  const today = local(new Date(now).toISOString()).day;
  return day === today ? at.slice(0, 5) : `${day.slice(5)} ${at.slice(0, 5)}`;
}

export function duration(milliseconds: number): string {
  const minutes = Math.floor(Math.max(0, milliseconds) / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** An open stage says for how long, which tells work that hangs from work that runs. */
function waiting({ since, answered }: Stage, now: number): string | undefined {
  if (!since) return;
  const last = answered ? `, last answered ${moment(answered, now)}` : '';
  return `open for ${duration(now - Date.parse(since))}${last}`;
}

export function word(entry: Stage, now: number): string {
  if (entry.status === 'confirmed') return entry.label;
  return `${entry.label} (${waiting(entry, now) ?? entry.status})`;
}

export function headline(
  { lastProof, firstMissing }: { lastProof: Stage | null; firstMissing: Stage | null },
  now: number,
): string {
  const at = lastProof?.time ? `, ${local(lastProof.time).clock}` : '';
  const proof = lastProof ? `Last proof: ${lastProof.label}${at}.` : 'No proof.';
  const gap = firstMissing ? `First missing: ${word(firstMissing, now)}.` : 'Nothing missing.';
  return `${proof} ${gap}`;
}

export function stageLine(entry: Stage, now: number): string {
  const time = entry.time ? local(entry.time).clock : '';
  const facts = [entry.detail, waiting(entry, now)].filter(Boolean).join(', ');
  return `  ${time.padEnd(10)}${entry.status.padEnd(16)}${entry.label}${facts ? `  [${facts}]` : ''}`;
}

export function table(head: string[], rows: string[][]): string {
  const widths = head.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]!.length)),
  );
  return [head, ...rows]
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

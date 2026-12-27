import type { RuntimeConfig } from '@ovh/core/contracts';
import { configuration, type LaunchOptions } from './configuration';
import { liveRegistry } from './live-registry';
import { clock } from '../platform/runtime';
import { openTraceLog } from '../platform/trace-log';
import {
  recentTraces,
  traceWork,
  type Receiptless,
  type Stage,
  type Trace,
} from '../ingress/trace';

function read<T>(
  options: LaunchOptions,
  work: (log: ReturnType<typeof openTraceLog>, receiptless: Receiptless) => T,
): T {
  const { statePath, config } = configuration(options);
  const log = openTraceLog(statePath);
  const registry = liveRegistry();
  try {
    return work(log, receiptlessAdapters(config.values.profile, registry));
  } finally {
    registry.close();
    log.close();
  }
}

/** Asks each adapter's declared capabilities, so no provider is named here. */
function receiptlessAdapters(
  profile: RuntimeConfig['profile'],
  registry: ReturnType<typeof liveRegistry>,
): Receiptless {
  return (adapter) => {
    try {
      const live = { ...profile.live, adapter };
      const { capabilities } = registry.resolveLive({ ...profile, live }).resolved;
      return capabilities.contextInjection === 'unacknowledged';
    } catch {
      // An adapter that this profile cannot select declares nothing.
      return false;
    }
  };
}

/** The text of `ovh trace`: one piece of work, or the newest ones when no ID is given. */
export function trace(options: LaunchOptions, id?: string, json = false, asOf?: string): string {
  const now = Date.parse(asOf ?? clock.now());
  if (id) {
    const result = read(options, (log, receiptless) => traceWork(log, id, receiptless));
    return json ? JSON.stringify(result) : formatTrace(result, now);
  }
  const results = read(options, (log, receiptless) => recentTraces(log, receiptless));
  return json ? JSON.stringify(results) : formatList(results, now);
}

const pad = (value: number) => String(value).padStart(2, '0');
function local(time: string): { day: string; clock: string } {
  const date = new Date(time);
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    clock: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
  };
}

function moment(time: string, now: number): string {
  const { day, clock: at } = local(time);
  const today = local(new Date(now).toISOString()).day;
  return day === today ? at.slice(0, 5) : `${day.slice(5)} ${at.slice(0, 5)}`;
}

function duration(milliseconds: number): string {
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

function word(entry: Stage, now: number): string {
  if (entry.status === 'confirmed') return entry.label;
  return `${entry.label} (${waiting(entry, now) ?? entry.status})`;
}

function headline({ lastProof, firstMissing }: Trace, now: number): string {
  const at = lastProof?.time ? `, ${local(lastProof.time).clock}` : '';
  const proof = lastProof ? `Last proof: ${lastProof.label}${at}.` : 'No proof.';
  const gap = firstMissing ? `First missing: ${word(firstMissing, now)}.` : 'Nothing missing.';
  return `${proof} ${gap}`;
}

function formatTrace(result: Trace, now: number): string {
  const lines = [
    [result.id, result.name, ...result.related].join('  '),
    headline(result, now),
    '',
    `Conversation ${result.conversationId}`,
  ];
  let day = '';
  for (const entry of result.stages) {
    const time = entry.time ? local(entry.time) : undefined;
    if (time && time.day !== day) lines.push(`  ${(day = time.day)}`);
    const facts = [entry.detail, waiting(entry, now)].filter(Boolean).join(', ');
    lines.push(
      `  ${(time?.clock ?? '').padEnd(10)}${entry.status.padEnd(16)}${entry.label}${facts ? `  [${facts}]` : ''}`,
    );
  }
  const notes = [...pollNote(result, now), ...result.notes];
  if (notes.length) lines.push('', ...notes);
  return lines.join('\n');
}

function pollNote({ polls }: Trace, now: number): string[] {
  if (!polls) return [];
  const { count, first, last } = polls;
  const since = first ? `from ${moment(first, now)} to` : 'last at';
  return [`${count} status poll${count === 1 ? '' : 's'} answered, ${since} ${moment(last, now)}.`];
}

function formatList(results: Trace[], now: number): string {
  if (!results.length) return 'No tool calls.';
  const rows = results.map((result) => {
    const first = result.stages[0]?.time;
    const when = first ? local(first) : undefined;
    return [
      result.id,
      when ? `${when.day.slice(5)} ${when.clock.slice(0, 5)}` : '',
      result.name,
      result.lastProof?.label ?? 'none',
      result.firstMissing ? word(result.firstMissing, now) : 'nothing',
    ];
  });
  const head = ['ID', 'TIME', 'TOOL', 'LAST PROOF', 'FIRST MISSING'];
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

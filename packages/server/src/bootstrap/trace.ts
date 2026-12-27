import type { RuntimeConfig } from '@ovh/core/contracts';
import { configuration, type LaunchOptions } from './configuration';
import { liveRegistry } from './live-registry';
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
export function trace(options: LaunchOptions, id?: string, json = false): string {
  if (id) {
    const result = read(options, (log, receiptless) => traceWork(log, id, receiptless));
    return json ? JSON.stringify(result) : formatTrace(result);
  }
  const results = read(options, (log, receiptless) => recentTraces(log, receiptless));
  return json ? JSON.stringify(results) : formatList(results);
}

const pad = (value: number) => String(value).padStart(2, '0');
function local(time: string): { day: string; clock: string } {
  const date = new Date(time);
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    clock: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
  };
}

const word = ({ label, status }: Stage) =>
  status === 'confirmed' ? label : `${label} (${status})`;

function headline({ lastProof, firstMissing }: Trace): string {
  const at = lastProof?.time ? `, ${local(lastProof.time).clock}` : '';
  const proof = lastProof ? `Last proof: ${lastProof.label}${at}.` : 'No proof.';
  return `${proof} ${firstMissing ? `First missing: ${word(firstMissing)}.` : 'Nothing missing.'}`;
}

function formatTrace(result: Trace): string {
  const lines = [
    [result.id, result.name, ...result.related].join('  '),
    headline(result),
    '',
    `Conversation ${result.conversationId}`,
  ];
  let day = '';
  for (const entry of result.stages) {
    const time = entry.time ? local(entry.time) : undefined;
    if (time && time.day !== day) lines.push(`  ${(day = time.day)}`);
    const detail = entry.detail ? `  [${entry.detail}]` : '';
    lines.push(
      `  ${(time?.clock ?? '').padEnd(10)}${entry.status.padEnd(16)}${entry.label}${detail}`,
    );
  }
  if (result.notes.length) lines.push('', ...result.notes);
  return lines.join('\n');
}

function formatList(results: Trace[]): string {
  if (!results.length) return 'No tool calls in the last 30 days.';
  const rows = results.map((result) => {
    const first = result.stages[0]?.time;
    const when = first ? local(first) : undefined;
    return [
      result.id,
      when ? `${when.day.slice(5)} ${when.clock.slice(0, 5)}` : '',
      result.name,
      result.lastProof?.label ?? 'none',
      result.firstMissing ? word(result.firstMissing) : 'nothing',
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

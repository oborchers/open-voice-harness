import type { RuntimeConfig } from '@ovh/core/contracts';
import { configuration, type LaunchOptions } from './configuration';
import { liveRegistry } from './live-registry';
import { clock } from '../platform/runtime';
import { openTraceLog } from '../platform/trace-log';
import { recentTraces, traceWork, type Receiptless, type Trace } from '../ingress/trace';
import { recentCallTraces, traceCall } from '../ingress/trace-call';
import { formatCall, formatCallList } from './trace-calls';
import { headline, local, moment, stageLine, table, word } from './trace-text';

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

export interface TraceRequest {
  /** A call_, task_, msg_, att_, req_ or txt_ ID, or the ID of a voice call. */
  id?: string | undefined;
  /** List the newest voice calls. */
  calls?: boolean;
  json?: boolean;
  asOf?: string;
}

/** The text of `ovh trace`: one piece of work, one voice call, or the newest of either. */
export function trace(options: LaunchOptions, request: TraceRequest = {}): string {
  const { id, calls, json, asOf } = request;
  const now = Date.parse(asOf ?? clock.now());
  return read(options, (log, receiptless) => {
    const shown = <T>(value: T, format: (value: T, now: number) => string) =>
      json ? JSON.stringify(value) : format(value, now);
    if (calls) return shown(recentCallTraces(log), formatCallList);
    if (!id) return shown(recentTraces(log, receiptless), formatList);
    const call = traceCall(log, id);
    if (call) return shown(call, formatCall);
    return shown(traceWork(log, id, receiptless), formatTrace);
  });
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
    lines.push(stageLine(entry, now));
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
  return table(head, rows);
}

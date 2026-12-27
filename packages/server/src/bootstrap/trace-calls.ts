import { seconds, type CallTrace, type Startup } from '../ingress/trace-call';
import { duration, headline, local, moment, stageLine, table } from './trace-text';

const startColumns = [
  ['MIC', 'microphoneOpenedMs'],
  ['DEVICE', 'devicePreparedMs'],
  ['READY', 'providerReadyMs'],
] as const;

export function formatCallList(results: CallTrace[], now: number): string {
  if (!results.length) return 'No voice calls.';
  const rows = results.map((result) => [
    result.id,
    moment(result.startedAt, now),
    result.running ? 'running' : lasted(result),
    result.provider ?? '',
    result.lastProof?.label ?? 'none',
    result.firstMissing?.label ?? 'nothing',
    ...startColumns.map(([, key]) => tap(result.startup, key)),
  ]);
  const head = ['CALL', 'START', 'LENGTH', 'PROVIDER', 'LAST PROOF', 'FIRST MISSING'];
  return [
    table([...head, ...startColumns.map(([title]) => title)], rows),
    '',
    'MIC, DEVICE and READY count from the tap, on the clock of the device.',
  ].join('\n');
}

const tap = (startup: Startup, key: keyof Startup) =>
  startup[key] === undefined ? '' : seconds(startup[key]);

function lasted({ durationMs, durationIsMinimum }: CallTrace): string {
  const length = durationMs < 60_000 ? seconds(durationMs) : duration(durationMs);
  return durationIsMinimum ? `at least ${length}` : length;
}

export function formatCall(result: CallTrace, now: number): string {
  const started = local(result.startedAt);
  const lines = [
    `Call ${result.id}`,
    headline(result, now),
    '',
    `Conversation ${result.conversationId}, started ${started.day} ${started.clock}, ` +
      `${result.running ? 'running' : `lasted ${lasted(result)}`}, ` +
      `provider ${result.provider ?? 'not recorded'}`,
    ...result.stages.map((entry) => stageLine(entry, now)),
  ];
  if (result.occurrences.length) {
    lines.push('', 'What happened');
    for (const { time, what, detail, count } of result.occurrences) {
      const times = count > 1 ? ` (${count} times)` : '';
      lines.push(`  ${local(time).clock}  ${what}${detail ? `  [${detail}]` : ''}${times}`);
    }
  }
  lines.push('', result.work.length ? 'Work of this call' : 'No tool calls in this call.');
  for (const { time, id, name, state, taskId } of result.work) {
    const task = taskId ? `  ${taskId}` : '';
    lines.push(`  ${local(time).clock}  ${id}  ${name}  ${state}${task}`);
  }
  if (result.notes.length) lines.push('', ...result.notes);
  return lines.join('\n');
}

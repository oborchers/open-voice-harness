import { isRuntimeFailure } from '@ovh/core';
import { voiceToolName, type Event } from '@ovh/core/contracts';

const failedTool = new Set(['tool.failed', 'tool.timeout', 'tool.unavailable', 'tool.needs auth']);
type FailureStreak = { first: number; last: number; count: number };

function toolRecord({ data }: Event) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  if (typeof data['name'] !== 'string') return;
  return {
    name: data['name'],
    id: typeof data['id'] === 'string' ? data['id'] : undefined,
    input: data['input'] ?? null,
  };
}

function repeatedToolFailures(events: Event[]) {
  const requested = new Map<string, string>();
  const failures = new Map<string, FailureStreak>();
  const completed: FailureStreak[] = [];
  for (const event of events) {
    const tool = toolRecord(event);
    if (!tool) continue;
    const { id, name, input } = tool;
    if (event.type === 'tool.requested' && id) {
      requested.set(id, voiceToolName(name, input));
    } else if (failedTool.has(event.type) || event.type === 'tool.succeeded') {
      const target = id ? (requested.get(id) ?? name) : name;
      const previous = failures.get(target);
      if (event.type === 'tool.succeeded') {
        if (previous) completed.push(previous);
        failures.delete(target);
      } else {
        const streak = previous ?? { first: event.seq, last: event.seq, count: 0 };
        streak.last = event.seq;
        streak.count++;
        failures.set(target, streak);
      }
    }
  }
  return [...completed, ...failures.values()]
    .filter(({ count }) => count > 1)
    .map(({ first, last, count }) => ({
      check: 'repeated_tool_failure',
      seq: last,
      detail: `The same tool failed ${count} times (first failure at #${first}).`,
    }));
}

function internalFailure({ type, data, seq }: Event) {
  if (type === 'server.error')
    return { check: 'internal_error', seq, detail: 'Open Voice Harness request failed.' };
  if (type !== 'runtime.failure' || !isRuntimeFailure(data) || data.category !== 'internal') return;
  const occurrences =
    data.count && data.count > 1 ? ` (${data.count} occurrences in one minute)` : '';
  return {
    check: 'internal_error',
    seq,
    detail: `Open Voice Harness failure at ${data.location} (${data.errorClass})${occurrences}.`,
  };
}

export function reportFailures(events: Event[]) {
  return [
    ...events.map(internalFailure).filter((finding) => finding !== undefined),
    ...repeatedToolFailures(events),
  ];
}

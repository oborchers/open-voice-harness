import { isRuntimeFailure } from '@ovh/core';
import { voiceToolName, type Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

const failedTool = new Set(['tool.failed', 'tool.timeout', 'tool.unavailable', 'tool.needs auth']);

export function reportFailures(events: Event[]) {
  const findings: { check: string; seq: number; detail: string }[] = [];
  const requested = new Map<string, string>();
  const failures = new Map<string, { first: number; last: number; count: number }>();
  for (const event of events) {
    const data = eventData(event);
    if (event.type === 'runtime.failure' && isRuntimeFailure(event.data)) {
      const { category, location, errorClass } = event.data;
      if (category === 'internal')
        findings.push({
          check: 'internal_error',
          seq: event.seq,
          detail: `Open Voice Harness failure at ${location} (${errorClass}).`,
        });
    } else if (event.type === 'server.error') {
      findings.push({
        check: 'internal_error',
        seq: event.seq,
        detail: 'Open Voice Harness request failed.',
      });
    }

    const id = typeof data['id'] === 'string' ? data['id'] : undefined;
    const name = typeof data['name'] === 'string' ? data['name'] : undefined;
    if (event.type === 'tool.requested' && id && name) {
      requested.set(
        id,
        voiceToolName(
          name,
          (event.data as { input?: import('@ovh/core/contracts').JsonValue }).input ?? null,
        ),
      );
    } else if (failedTool.has(event.type)) {
      const target = (id ? requested.get(id) : undefined) ?? name;
      if (!target) continue;
      const previous = failures.get(target);
      failures.set(target, {
        first: previous?.first ?? event.seq,
        last: event.seq,
        count: (previous?.count ?? 0) + 1,
      });
    }
  }
  for (const { first, last, count } of failures.values()) {
    if (count < 2) continue;
    findings.push({
      check: 'repeated_tool_failure',
      seq: last,
      detail: `The same tool failed ${count} times (first failure at #${first}).`,
    });
  }
  return findings;
}

import { isRuntimeFailure } from '@ovh/core';
import { eventData } from './report-data';
import { plainMcpServer, voiceToolName, type Event } from '@ovh/core/contracts';

const failedTool = new Set(['tool.failed', 'tool.timeout', 'tool.unavailable', 'tool.needs auth']);
const individualFailure = new Set([...failedTool, 'tool.unknown']);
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

export function reportToolFailures(events: Event[]) {
  const requested = new Map<string, string>();
  const calls = new Map<string, ReturnType<typeof eventData>>();
  for (const event of events) {
    const tool = toolRecord(event);
    if (event.type === 'tool.requested' && tool?.id)
      requested.set(tool.id, voiceToolName(tool.name, tool.input));
    const data = eventData(event);
    if (
      event.type === 'mcp.observation' &&
      data['phase'] === 'call' &&
      typeof data['callId'] === 'string'
    )
      calls.set(data['callId'], data);
  }
  return events
    .filter(({ type }) => individualFailure.has(type))
    .map((event) => toolFailure(event, requested, calls));
}

type ToolFailure = {
  seq: number;
  time: string;
  status: string;
  affectsStatus: boolean;
  delivery?: string;
  server?: string;
  reason?: string;
};

function toolFailure(
  event: Event,
  requested: Map<string, string>,
  calls: Map<string, ReturnType<typeof eventData>>,
): ToolFailure {
  const tool = toolRecord(event);
  const evidence = tool?.id ? calls.get(tool.id) : undefined;
  const row = { seq: event.seq, time: event.time, status: event.type.slice('tool.'.length) };
  if (tool?.name !== 'mcp_call' && evidence === undefined) return { ...row, affectsStatus: false };
  const target = tool?.id ? requested.get(tool.id) : undefined;
  const server = mcpServer(evidence, target);
  const reason = evidence?.['reason'];
  const affectsStatus = mcpAffectsStatus(event.type, evidence);
  return {
    ...row,
    affectsStatus,
    ...(typeof reason === 'string' ? { reason } : {}),
    delivery: typeof evidence?.['delivery'] === 'string' ? evidence['delivery'] : 'unknown',
    ...(server ? { server } : {}),
  };
}

function mcpAffectsStatus(
  type: string,
  evidence: ReturnType<typeof eventData> | undefined,
): boolean {
  const reason = evidence?.['reason'];
  if (reason === 'cancelled') return false;
  return (
    type !== 'tool.failed' ||
    (evidence !== undefined && reason !== 'protocol_error' && reason !== 'response_received')
  );
}

function mcpServer(evidence: ReturnType<typeof eventData> | undefined, target: string | undefined) {
  if (typeof evidence?.['server'] === 'string') return evidence['server'];
  return target ? plainMcpServer(target) : undefined;
}

export function reportToolInformation(events: Event[]) {
  const tools = reportToolFailures(events)
    .filter(({ affectsStatus }) => !affectsStatus)
    .map(({ seq, status, reason }) => ({
      check: 'tool_failure',
      seq,
      detail:
        reason === 'cancelled'
          ? 'The MCP action was cancelled. See toolFailures for local evidence.'
          : `A tool returned ${status}. See toolFailures for local evidence.`,
    }));
  const initial = events
    .filter((event) => {
      const data = eventData(event);
      return (
        event.type === 'mcp.observation' &&
        data['previousState'] === 'idle' &&
        (data['state'] === 'needs auth' || data['state'] === 'unavailable')
      );
    })
    .map(({ seq }) => ({
      check: 'mcp_initial_state',
      seq,
      detail:
        'An MCP client has not connected. See its server, phase and observed reason in the timeline.',
    }));
  return [...tools, ...initial];
}

/** Which field of a request was refused. It is the sender's mistake, so the status stays. */
export function reportRejectedInput(events: Event[]) {
  return events
    .filter(({ type }) => type === 'input.rejected')
    .map((event) => {
      const { route, tool, error } = eventData(event);
      const where = String(tool ?? route);
      return { check: 'rejected_input', seq: event.seq, detail: `${where}: ${String(error)}` };
    });
}

export function reportFailures(events: Event[]) {
  return [
    ...events.map(internalFailure).filter((finding) => finding !== undefined),
    ...repeatedToolFailures(events),
    ...reportToolFailures(events)
      .filter(({ affectsStatus }) => affectsStatus)
      .map(({ seq, status, delivery }) => ({
        check: 'tool_failure',
        seq,
        detail: `Tool ${status}; local dispatch evidence: ${delivery}. No remote delivery proof is implied.`,
      })),
    ...events
      .filter(({ type, data }) => {
        if (type !== 'mcp.observation' || !data || typeof data !== 'object' || Array.isArray(data))
          return false;
        return (
          data['previousState'] === 'ready' &&
          (data['state'] === 'unavailable' || data['state'] === 'needs auth')
        );
      })
      .map(({ seq }) => ({
        check: 'mcp_connection_failure',
        seq,
        detail:
          'An MCP client became unavailable. See its server, phase and observed reason in the timeline.',
      })),
  ];
}

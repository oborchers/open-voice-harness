import type { Event } from '@ovh/core/contracts';

const phases = [
  'requested',
  'running',
  'waiting_input',
  'succeeded',
  'failed',
  'denied',
  'cancelled',
  'unknown',
  'unavailable',
  'timeout',
  'needs_auth',
] as const;
type ToolPhase = (typeof phases)[number];
export interface ToolObservation {
  operationId: string;
  phase: ToolPhase;
  timeMs: number;
  tool: 'builtin' | 'external';
  mode: 'voice' | 'text' | 'http' | 'builtin' | 'unknown';
  durationMs?: number;
}

/** Closed vocabulary: never use a tool/server/model name as an open label. */
const builtins = new Set([
  'agent_submit',
  'agent_list',
  'agent_cancel',
  'status',
  'conversation_updates',
  'message_defer',
  'message_resume',
  'call_control',
  'answer',
  'artifact',
  'recall',
]);
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Only explicit persisted lifecycle events cross this projection boundary. */
export function toolObservation(event: Event): ToolObservation | undefined {
  const data = object(event.data);
  const record = event.type === 'record.changed';
  const rawPhase = record ? data['state'] : event.type.slice(5);
  const phase = rawPhase === 'needs auth' ? 'needs_auth' : rawPhase;
  if ((!record && !event.type.startsWith('tool.')) || !phases.includes(phase as ToolPhase)) return;
  const operationId = data['id'];
  if (typeof operationId !== 'string' || !/^call_[0-9A-HJKMNP-TV-Z]{26}$/.test(operationId)) return;
  const details = record ? object(data['data']) : data;
  const name = details['name'];
  if (typeof name !== 'string') return;
  const timeMs = Date.parse(event.time);
  if (!Number.isFinite(timeMs)) return;
  const scope = details['scope'];
  const durationMs = data['durationMs'];
  return {
    operationId,
    phase: phase as ToolPhase,
    timeMs,
    tool: toolClass(name),
    mode: inputMode(scope),
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? { durationMs }
      : {}),
  };
}

export function toolClass(name: unknown): ToolObservation['tool'] {
  return typeof name === 'string' && builtins.has(name) ? 'builtin' : 'external';
}

export function inputMode(scope: unknown): ToolObservation['mode'] {
  if (typeof scope !== 'string') return 'unknown';
  if (scope.startsWith('live:')) return 'voice';
  if (scope === 'typed') return 'text';
  return scope === 'http' || scope === 'builtin' ? scope : 'unknown';
}

import type { Store } from '@ovh/core';
import type { TelemetryConfig } from '@ovh/core/contracts';
import { telemetryExporter } from '../platform/telemetry';
import { telemetryIdentity } from '../platform/telemetry-identity';
import type { TelemetrySpan } from '../platform/telemetry-wire';
import type { SecretOptions } from '../platform/secrets';
import { toolObservation, type ToolObservation } from './telemetry-projection';

type Exporter = ReturnType<typeof telemetryExporter>;
type Operation = {
  traceId: string;
  started: number;
  phases: Set<string>;
  mode: ToolObservation['mode'];
  terminal: boolean;
};
const subscriptions = new WeakMap<Store, { close(): void }>();
const operationLimit = 256;
const terminals = new Set([
  'succeeded',
  'failed',
  'denied',
  'cancelled',
  'unknown',
  'unavailable',
  'timeout',
  'needs_auth',
]);
const failures = new Set(['failed', 'timeout', 'unavailable', 'needs_auth']);

/** One listener per Store, independent of selected conversation and call presence. */
export function startTelemetry(
  store: Store,
  config: TelemetryConfig | undefined,
  secrets: SecretOptions,
  create: typeof telemetryExporter = telemetryExporter,
) {
  if (config?.enabled !== true) return;
  const existing = subscriptions.get(store);
  if (existing) return existing;
  const exporter = create(config, secrets);
  const operations = new Map<string, Operation>();
  const unsubscribe = store.subscribe((event) => {
    try {
      const observation = toolObservation(event);
      if (!observation) return;
      const operation = observe(operations, observation, exporter);
      if (operation.terminal || operation.phases.has(observation.phase)) return;
      operation.phases.add(observation.phase);
      operation.terminal = terminals.has(observation.phase);
      exporter.offer('traces', toolSpan(observation, operation));
    } catch {
      exporter.loss();
    }
  });
  const handle = {
    close() {
      unsubscribe();
      subscriptions.delete(store);
      operations.clear();
      exporter.close();
    },
  };
  subscriptions.set(store, handle);
  return handle;
}

function observe(operations: Map<string, Operation>, value: ToolObservation, exporter: Exporter) {
  const prior = operations.get(value.operationId);
  if (prior) return prior;
  if (operations.size === operationLimit) {
    const first =
      [...operations].find(([, operation]) => operation.terminal) ??
      operations.entries().next().value!;
    operations.delete(first[0]);
    if (!first[1].terminal) exporter.loss();
  }
  const operation: Operation = {
    traceId: telemetryIdentity(16),
    started: value.timeMs,
    phases: new Set(),
    mode: value.mode,
    terminal: false,
  };
  operations.set(value.operationId, operation);
  return operation;
}

function toolSpan(value: ToolObservation, operation: Operation): TelemetrySpan {
  if (value.mode !== 'unknown') operation.mode = value.mode;
  const terminal = terminals.has(value.phase);
  const knownStart = operation.phases.has('requested');
  const start = terminal && knownStart ? operation.started : value.timeMs;
  const attributes = {
    'ovh.operation.id': value.operationId,
    'ovh.tool.phase': value.phase,
    'ovh.tool.class': value.tool,
    'ovh.input.mode': operation.mode,
    'ovh.evidence': 'persisted',
  };
  return {
    traceId: operation.traceId,
    spanId: telemetryIdentity(8),
    name: `tool.${value.phase}`,
    kind: 1,
    startTimeUnixNano: String(BigInt(Math.trunc(start)) * 1_000_000n),
    endTimeUnixNano: String(BigInt(Math.trunc(Math.max(start, value.timeMs))) * 1_000_000n),
    attributes: [
      ...Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } })),
      { key: 'ovh.tool.start_observed', value: { boolValue: knownStart } },
      ...(value.durationMs === undefined
        ? []
        : [
            {
              key: 'ovh.tool.execution_duration_ms',
              value: { doubleValue: value.durationMs },
            },
          ]),
    ],
    status: { code: failures.has(value.phase) ? 2 : 0 },
  };
}

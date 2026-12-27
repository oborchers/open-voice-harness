import { operationTraceId, type Call, type Event } from '@ovh/core/contracts';
import { telemetryIdentity } from '../platform/telemetry-identity';
import type { telemetryExporter } from '../platform/telemetry';
import { linkOf, Operations, type Link, type WorkStore } from './telemetry-links';
import {
  inputMode,
  toolClass,
  toolObservation,
  type ToolObservation,
} from './telemetry-projection';
import { telemetrySpan } from './telemetry-spans';
import {
  dispatchAttempt,
  isRemoteWork,
  object,
  receipt,
  stageFacts,
  type Fact,
} from './telemetry-stages';

type Exporter = ReturnType<typeof telemetryExporter>;
type Operation = {
  traceId: string;
  started: number;
  phases: Set<string>;
  mode: ToolObservation['mode'];
  terminal: boolean;
};

const limits = { operations: 256, exported: 4096, deferred: 256 };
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
const phaseStages: Record<string, string> = {
  requested: 'requested',
  running: 'started',
  waiting_input: 'approval',
};
const acknowledged = new Set(['model.accepted', 'delivery.handed_to_page']);

const traceOf = (operationId: string) => operationTraceId(operationId) ?? telemetryIdentity(16);

function bounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key, value);
}

/** Turns committed events into the spans of each piece of work. Holds only IDs and times. */
export class TelemetryWork {
  private readonly operations = new Map<string, Operation>();
  private readonly links: Operations;
  private readonly exported = new Map<string, true>();
  /** Remote calls whose late result went into the silent context of a call. */
  private readonly offered = new Map<string, true>();
  /** The work that a later call read, by the ID of that call. */
  private readonly readers = new Map<string, Map<string, Link>>();
  private readonly dispatches = new Map<string, number>();
  /** Attempts that the model received under the ID of the first one. */
  private readonly batches = new Map<string, string[]>();
  private batch: string | undefined;
  private deferred: (() => void)[] = [];
  private timer: ReturnType<typeof setImmediate> | undefined;
  constructor(
    private readonly store: WorkStore,
    private readonly exporter: Exporter,
  ) {
    this.links = new Operations(store);
  }
  observe(event: Event): void {
    this.batched(event);
    this.submitted(event);
    this.resumed(event);
    const tool = toolObservation(event);
    if (tool) this.tool(event, tool);
    const attempt = dispatchAttempt(event);
    if (attempt?.startedMs !== undefined)
      bounded(this.dispatches, attempt.id, attempt.startedMs, limits.operations);
    else if (attempt?.step) {
      const startMs = this.dispatches.get(attempt.id);
      this.dispatches.delete(attempt.id);
      this.stage({ ...attempt.step, ...(startMs === undefined ? {} : { startMs }) });
    }
    for (const fact of stageFacts(event)) this.received(fact);
  }
  close(): void {
    if (this.timer) clearImmediate(this.timer);
    this.deferred = [];
    this.operations.clear();
  }
  private remote(callId: string): boolean {
    return isRemoteWork(this.store.record(callId));
  }
  private tool(event: Event, value: ToolObservation): void {
    // A server that took a task answers at once. That answer is its receipt, not the end.
    if (value.phase === 'succeeded' && this.remote(value.operationId)) {
      const task = object(object(this.store.record(value.operationId)?.data)['remoteTask']);
      if (event.type === 'tool.succeeded' && typeof task['taskId'] === 'string')
        this.stage(receipt(value.operationId, value.timeMs));
      return;
    }
    const operation = this.operation(value);
    if (operation.terminal || operation.phases.has(value.phase)) return;
    if (value.mode !== 'unknown') operation.mode = value.mode;
    const terminal = terminals.has(value.phase);
    const startObserved = operation.phases.has('requested');
    operation.phases.add(value.phase);
    operation.terminal = terminal;
    this.exporter.offer(
      'traces',
      telemetrySpan({
        traceId: operation.traceId,
        spanId: telemetryIdentity(8),
        name: `tool.${value.phase}`,
        startMs: terminal && startObserved ? operation.started : value.timeMs,
        endMs: value.timeMs,
        attributes: {
          'ovh.operation.id': value.operationId,
          'ovh.stage': phaseStages[value.phase] ?? 'result',
          'ovh.tool.phase': value.phase,
          'ovh.tool.class': value.tool,
          'ovh.input.mode': operation.mode,
          'ovh.evidence': 'persisted',
        },
        startObserved,
        durationMs: value.durationMs,
        failed: failures.has(value.phase),
      }),
    );
  }
  private operation(value: ToolObservation): Operation {
    const prior = this.operations.get(value.operationId);
    if (prior) return prior;
    if (this.operations.size === limits.operations) {
      const first =
        [...this.operations].find(([, operation]) => operation.terminal) ??
        this.operations.entries().next().value!;
      this.operations.delete(first[0]);
      if (!first[1].terminal) this.exporter.loss();
    }
    const operation: Operation = {
      traceId: traceOf(value.operationId),
      started: value.timeMs,
      phases: new Set(),
      mode: value.mode,
      terminal: false,
    };
    this.operations.set(value.operationId, operation);
    return operation;
  }
  /** A task that works again can ask again. */
  private resumed(event: Event): void {
    const { id, state } = object(event.data);
    if (event.type !== 'record.changed' || state === 'waiting_input') return;
    if (typeof id === 'string' && id.startsWith('task_'))
      this.exported.delete(`${id}|task.input_required`);
  }
  /** The stored submission names its task, so no search through the calls is needed. */
  private submitted(event: Event): void {
    const data = object(event.data);
    if (event.type !== 'record.changed' || object(data['data'])['name'] !== 'agent_submit') return;
    this.links.learn(data as unknown as Call);
  }
  /** Attempts of one batch are written in one transaction, one record after the other. */
  private batched(event: Event): void {
    if (event.type !== 'record.changed') {
      this.batch = undefined;
      return;
    }
    const { id, state } = object(event.data);
    // A later update of an attempt, such as a receipt, says nothing about its batch.
    const created = typeof id === 'string' && id.startsWith('att_') && state === 'pending';
    if (!created || this.exported.has(`${id}|delivery.attempted`)) {
      this.batch = undefined;
      return;
    }
    const members = this.batch && this.batches.get(this.batch);
    if (members) members.push(id);
    else {
      this.batch = id;
      bounded(this.batches, id, [], limits.operations);
    }
  }
  /** What a model or its page received also stands for the rest of a batch and for a later read. */
  private received(fact: Fact): void {
    if (!acknowledged.has(fact.name)) return this.stage(fact);
    for (const ref of [fact.ref, ...(this.batches.get(fact.ref) ?? [])])
      this.stage({ ...fact, ref });
    const read = this.readers.get(fact.ref);
    for (const [ref, link] of read ?? [])
      this.link(
        {
          ...fact,
          ref,
          stage: fact.name === 'model.accepted' ? 'fetchedAccepted' : 'fetchedAcceptedPage',
          key: `${fact.name}:${fact.ref}`,
          attributes: { 'ovh.fetch.operation.id': fact.ref },
        },
        link,
      );
  }
  /** The stage of a step about a call, or none where it only concerns the receipt. */
  private named(fact: Fact): Fact | undefined {
    if (!fact.ref.startsWith('call_')) return fact;
    const late = fact.stage === 'resultSent' || acknowledged.has(fact.name);
    if (!late) return fact;
    const page = fact.name === 'delivery.handed_to_page';
    if (!this.remote(fact.ref))
      return acknowledged.has(fact.name)
        ? { ...fact, stage: page ? 'resultAcceptedPage' : 'resultAccepted' }
        : fact;
    if (fact.stage === 'resultSent' || !this.offered.has(fact.ref)) return;
    return { ...fact, stage: page ? 'contextAcceptedPage' : 'contextAccepted' };
  }
  private stage(input: Fact): void {
    const fact = this.named(input);
    if (!fact || this.exported.has(`${fact.ref}|${fact.key}`)) return;
    if (fact.name === 'result.handed_over')
      bounded(this.offered, fact.ref, true, limits.operations);
    const link = linkOf(this.store, fact.ref);
    if (!link) return;
    const reader = fact.attributes?.['ovh.fetch.operation.id'];
    if (fact.name === 'result.fetched' && reader) {
      const read = this.readers.get(reader) ?? new Map<string, Link>();
      read.set(fact.ref, link);
      bounded(this.readers, reader, read, limits.operations);
    }
    this.link(fact, link);
  }
  private link(fact: Fact, link: Link): void {
    const key = `${fact.ref}|${fact.key}`;
    if (this.exported.has(key)) return;
    bounded(this.exported, key, true, limits.exported);
    if (this.links.settled(link.root) && !this.deferred.length) return this.offer(fact, link);
    // The call that submitted a task stores its ID only after the task has begun.
    if (this.deferred.length >= limits.deferred) return this.exporter.loss();
    this.deferred.push(() => this.offer(fact, link));
    this.timer ??= setImmediate(() => this.flush());
  }
  private flush(): void {
    const waiting = this.deferred;
    this.deferred = [];
    this.timer = undefined;
    for (const offer of waiting) {
      try {
        offer();
      } catch {
        this.exporter.loss();
      }
    }
  }
  private mode(operationId: string): string {
    return inputMode(object(this.store.record(operationId)?.data)['scope']);
  }
  /** IDs and fixed words only. */
  private attributes(operationId: string, fact: Fact, link: Link): Record<string, string> {
    return {
      'ovh.operation.id': operationId,
      'ovh.stage': fact.stage,
      'ovh.tool.class': toolClass(object(this.store.record(operationId)?.data)['name']),
      'ovh.evidence': 'persisted',
      ...(link.root.startsWith('task_') ? { 'ovh.task.id': link.root } : {}),
      ...(link.message ? { 'ovh.message.id': link.message } : {}),
      ...(link.attempt ? { 'ovh.attempt.id': link.attempt } : {}),
      ...fact.attributes,
    };
  }
  private offer(fact: Fact, link: Link): void {
    const operationId = this.links.of(link.root);
    const operation = this.operations.get(operationId);
    const finished = fact.stage === 'finished' || fact.stage === 'agentFinished';
    if (operation && finished) operation.terminal = true;
    const since = finished ? operation?.started : undefined;
    this.exporter.offer(
      'traces',
      telemetrySpan({
        traceId: operation?.traceId ?? traceOf(operationId),
        spanId: fact.spanId ?? telemetryIdentity(8),
        name: fact.name,
        startMs: fact.startMs ?? since ?? fact.timeMs,
        endMs: fact.timeMs,
        attributes: {
          ...this.attributes(operationId, fact, link),
          'ovh.input.mode': operation?.mode ?? this.mode(operationId),
        },
        startObserved: operation?.phases.has('requested') ?? false,
        failed: fact.failed === true,
      }),
    );
  }
}

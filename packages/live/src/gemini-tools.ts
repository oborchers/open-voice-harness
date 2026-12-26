import type { ExternalEnvelope, LiveConnect, LiveEvent, LiveTool } from '@ovh/core/contracts';
import type { GeminiFunctionResult } from './generated/provider-contracts';
import { geminiProviderKeys } from './provider-events';
import { object, text } from './protocol';

export function geminiDeclarations(tools: readonly LiveTool[] = []) {
  return tools.map(({ name, description, parameters }) => ({
    type: 'function',
    name,
    description,
    parameters,
  }));
}

type Requested = Extract<LiveEvent, { type: 'toolRequested' }>;
type Outcome = Pick<GeminiFunctionResult, 'is_error' | 'result'>;

interface Call {
  name: string;
  /** The first ID runs. Later ones repeat it and get the same answer. */
  ids: string[];
  outcome?: Outcome;
}

let nextSession = 0;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const record = object(value);
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`;
}

function answer(id: string, name: string, outcome: Outcome): GeminiFunctionResult {
  return { event_type: geminiProviderKeys.functionResult, call_id: id, name, ...outcome };
}

/**
 * Gemini repeats a call under a new ID, with the same name and arguments. While the first runs, or
 * after its result without new input, the repeat gets the stored state and never runs again. The
 * result of a call that may change something, or an announcement of our own, makes a read run again.
 */
export class GeminiTools {
  private scope = '';
  private readonly offered = new Set<string>();
  private readonly reads = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly calls = new Map<string, Call>();
  private round = '';

  get hasPending(): boolean {
    return [...this.calls.values()].some((call) => !call.outcome);
  }

  open(input: LiveConnect): void {
    this.clear();
    this.offered.clear();
    this.reads.clear();
    this.offer(input.tools);
    this.scope = `gemini-live:${input.providerGen}:${++nextSession}`;
  }
  /** A declaration that was replaced during the call may still be called. */
  offer(tools: readonly LiveTool[] = []): void {
    for (const { name, effect } of tools) {
      this.offered.add(name);
      // Only a tool that is known to read may run again on the same request.
      if (effect === 'read') this.reads.add(name);
      else this.reads.delete(name);
    }
  }
  clear(): void {
    this.calls.clear();
    this.seen.clear();
  }
  /** After new input the same request means a new call. */
  newInput(): void {
    for (const [key, call] of this.calls) if (call.outcome) this.calls.delete(key);
  }
  /** After a change or an announcement a read is stale. A call with an effect stays guarded. */
  announced(): void {
    for (const [key, call] of this.calls)
      if (call.outcome && this.reads.has(call.name)) this.calls.delete(key);
  }

  request(
    value: Record<string, unknown>,
    providerGen: number,
    responseId: string,
  ): { event?: Requested; reply?: GeminiFunctionResult } {
    const id = text(value['call_id']);
    const name = text(value['name']);
    if (!id || !name || this.seen.has(id)) return {};
    this.seen.add(id);
    const args = value['arguments'] ?? {};
    if (!this.offered.has(name) || typeof args !== 'object' || args === null || Array.isArray(args))
      return { reply: answer(id, name, { is_error: true, result: { error: 'invalid_call' } }) };
    const key = `${name}:${canonical(args)}`;
    const stored = this.calls.get(key);
    if (stored) {
      if (stored.outcome) return { reply: answer(id, name, stored.outcome) };
      stored.ids.push(id);
      return {};
    }
    if (!this.hasPending) this.round = id;
    this.calls.set(key, { name, ids: [id] });
    return {
      event: {
        type: 'toolRequested',
        providerGen,
        callId: id,
        callScope: this.scope,
        responseId,
        name,
        arguments: JSON.stringify(args),
        toolRoundId: this.round,
      },
    };
  }

  result(id: string, envelope: ExternalEnvelope): GeminiFunctionResult[] {
    const call = [...this.calls.values()].find((item) => !item.outcome && item.ids[0] === id);
    if (!call) return [];
    const { text: payload, id: resultId, source, kind, time } = envelope;
    const output = { ...object(JSON.parse(payload)), id: resultId, source, kind, time };
    const status = text((output as Record<string, unknown>)['status']);
    call.outcome = {
      is_error: status !== 'succeeded' && status !== 'pending',
      result: output,
    };
    if (!this.reads.has(call.name)) this.announced();
    return call.ids.map((callId) => answer(callId, call.name, call.outcome!));
  }
}

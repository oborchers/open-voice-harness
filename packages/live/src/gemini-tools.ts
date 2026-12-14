import type { ExternalEnvelope, LiveConnect, LiveEvent, LiveTool } from '@ovh/core/contracts';
import { object, text } from './protocol';

export function geminiDeclarations(tools: readonly LiveTool[] = [], model?: string) {
  return tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parametersJsonSchema: parameters,
    ...(blockingModel(model) ? {} : { behavior: 'NON_BLOCKING' }),
  }));
}

function blockingModel(model?: string): boolean {
  return model === 'gemini-3.1-flash-live-preview';
}

let nextSession = 0;

export class GeminiTools {
  private scope = '';
  private model: string | undefined;
  private readonly detached = new Set<string>();
  private readonly pending = new Map<string, string>();

  constructor(private readonly emit: (event: LiveEvent) => void) {}

  get canSpeakWhilePending(): boolean {
    return !blockingModel(this.model);
  }

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  open(input: LiveConnect): void {
    this.clear();
    this.model = input.model;
    this.scope = `gemini-live:${input.providerGen}:${++nextSession}`;
  }

  clear(): void {
    this.pending.clear();
    this.detached.clear();
  }

  request(value: unknown, providerGen: number, responseId: string): void {
    const calls = object(value)['functionCalls'];
    if (!Array.isArray(calls)) return;
    const group: Extract<LiveEvent, { type: 'toolRequested' }>[] = [];
    for (const raw of calls) {
      const call = object(raw);
      const id = text(call['id']);
      const name = text(call['name']);
      if (!id || !name || this.pending.has(id) || this.detached.has(id)) continue;
      this.pending.set(id, name);
      group.push({
        type: 'toolRequested',
        providerGen,
        callId: id,
        callScope: this.scope,
        responseId,
        name,
        arguments: JSON.stringify(call['args'] ?? {}),
      });
    }
    const first = group[0];
    if (!first) return;
    for (const event of group)
      this.emit({
        ...event,
        toolRoundId: first.callId,
        ...(group.length > 1 ? { batchSize: group.length } : {}),
      });
  }

  cancel(value: unknown, providerGen: number): void {
    const ids = object(value)['ids'];
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      if (typeof id !== 'string' || !this.pending.delete(id)) continue;
      this.emit({ type: 'toolCancelled', providerGen, callId: id });
    }
  }

  result(id: string, envelope: ExternalEnvelope) {
    const name = this.pending.get(id);
    if (!name) return;
    this.pending.delete(id);
    const { text: payload, id: resultId, source, kind, time } = envelope;
    const output: Record<string, unknown> = {
      ...object(JSON.parse(payload)),
      id: resultId,
      source,
      kind,
      time,
    };
    const status = text(output['status']);
    if (status === 'pending') this.detached.add(id);
    return {
      toolResponse: {
        functionResponses: [
          {
            id,
            name,
            response: {
              output,
              ...(status === 'succeeded' || status === 'pending'
                ? {}
                : { error: status || 'failed' }),
            },
            ...(!blockingModel(this.model) && this.model !== 'gemini-3.8-live-extended-thinking'
              ? { scheduling: 'WHEN_IDLE' }
              : {}),
          },
        ],
      },
    };
  }
}

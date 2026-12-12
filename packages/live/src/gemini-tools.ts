import type { ExternalEnvelope, LiveConnect, LiveEvent, LiveTool } from '@ovh/core/contracts';
import { object, text } from './protocol';

export function geminiDeclarations(tools: readonly LiveTool[] = []) {
  return tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parametersJsonSchema: parameters,
    behavior: 'NON_BLOCKING',
  }));
}

let nextSession = 0;

export class GeminiTools {
  private scope = '';
  private readonly pending = new Map<string, string>();

  constructor(private readonly emit: (event: LiveEvent) => void) {}

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  open(input: LiveConnect): void {
    this.clear();
    this.scope = `gemini-live:${input.providerGen}:${++nextSession}`;
  }

  clear(): void {
    this.pending.clear();
  }

  request(value: unknown, providerGen: number, responseId: string): void {
    const calls = object(value)['functionCalls'];
    if (!Array.isArray(calls)) return;
    const group: Extract<LiveEvent, { type: 'toolRequested' }>[] = [];
    for (const raw of calls) {
      const call = object(raw);
      const id = text(call['id']);
      const name = text(call['name']);
      if (!id || !name || this.pending.has(id)) continue;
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
    for (const event of group)
      this.emit({ ...event, ...(group.length > 1 ? { batchSize: group.length } : {}) });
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
    return {
      toolResponse: {
        functionResponses: [
          {
            id,
            name,
            response: { output, ...(status === 'succeeded' ? {} : { error: status || 'failed' }) },
            scheduling: 'WHEN_IDLE',
          },
        ],
      },
    };
  }
}

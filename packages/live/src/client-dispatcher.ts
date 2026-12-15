import { gptConnectionOptions } from './adapter-settings';
import { gptProviderEvents } from './provider-events';
import { appendContent, preloadTokenizer, splitForAppend } from './gpt-injection';
import type {
  ClientDispatcherPorts,
  ExternalEnvelope,
  LiveConnect,
  LiveEvent,
  LiveTool,
  ModelExchange,
  ModelStep,
  Scheduler,
} from '@ovh/core/contracts';
import { ClientFormation } from './client-formation';
import { folderLabels, requestedFolder } from './client-folder-choice';
import type { ClientFragment, ClientOrder } from './client-formation';
import { number, object, text } from './protocol';

const clarifyTool: LiveTool = {
  name: 'client_clarify',
  description: 'The current user request is ambiguous. Ask for clarification.',
  parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
};

interface PendingClient {
  id: string;
  offset: number;
  exchanges: ModelExchange[];
  order?: ClientOrder;
  folderChoice?: FolderChoice & { workingFolder: string };
}
interface FolderChoice {
  order: ClientOrder;
  candidates: string[];
}

type ToolEvent =
  | Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>
  | Omit<Extract<LiveEvent, { type: 'toolCancelled' }>, 'providerGen'>;

interface ClientRound {
  step: ModelStep;
  results: ExternalEnvelope[];
  remaining: number;
  cancelTimeout?: () => void;
}

/** One model step produces a candidate. Only OVH may reserve and dispatch it. */
export class ClientDispatcher {
  private readonly formation: ClientFormation;
  private readonly callTimeoutMs: number;
  private session = '';
  private readonly seen = new Set<string>();
  private readonly queue: PendingClient[] = [];
  private readonly calls = new Map<string, number>();
  private round: ClientRound | undefined;
  private typedCandidate: ClientFragment | undefined;
  private folderChoice: FolderChoice | undefined;
  private stopTimer: (() => void) | undefined;
  private controller: AbortController | undefined;
  private closed = false;
  private paused = false;
  get pending(): boolean {
    return this.queue.length > 0 || this.calls.size > 0;
  }
  updateTools(tools: LiveTool[]): void {
    this.options.input.tools = tools;
  }
  constructor(
    private readonly options: {
      ports: ClientDispatcherPorts;
      scheduler: Scheduler;
      input: LiveConnect;
      emit(event: ToolEvent): void;
      send(event: object | string): void;
    },
  ) {
    preloadTokenizer();
    this.callTimeoutMs = (options.input.idle?.continuationTimeoutSeconds ?? 0) * 1000;
    this.formation = new ClientFormation(
      (gptConnectionOptions(options.input.options).confirmationTimeoutSeconds ?? 0) * 1000,
    );
  }
  event(event: { [key: string]: unknown }): void {
    if (this.closed) return;
    const type = event['type'];
    if (type === gptProviderEvents.sessionStarted) {
      this.session = text(object(event['session'])['id']) || this.session;
      this.paused = false;
    }
    if (
      type === gptProviderEvents.inputTranscriptDelta ||
      type === gptProviderEvents.outputTranscriptDelta
    ) {
      this.transcript(
        event,
        type === gptProviderEvents.inputTranscriptDelta ? 'user' : 'assistant',
      );
    }
    if (type === gptProviderEvents.delegationCreated) {
      const delegation = object(event['delegation']);
      const id = text(delegation['id']);
      const offset = number(event['offset_ms']);
      if (delegation['target'] !== 'client' || !id || offset === undefined || this.seen.has(id))
        return;
      this.seen.add(id);
      this.useTyped(offset);
      this.queue.push({ id, offset, exchanges: [] });
    }
    this.schedule();
  }
  private transcript(event: Record<string, unknown>, role: ClientFragment['role']): void {
    const start = number(event['start_ms']);
    const end = number(event['end_ms']);
    if (start === undefined || end === undefined) return;
    if (this.typedCandidate && start >= this.typedCandidate.start) this.typedCandidate = undefined;
    this.formation.add({
      role,
      text: text(event['delta']),
      start,
      end,
      received: this.options.ports.now(),
    });
  }
  typed(value: string, offset: number): void {
    if (this.closed) return;
    this.typedCandidate = {
      role: 'user',
      text: value,
      start: offset,
      end: offset,
      received: this.options.ports.now(),
      typed: true,
    };
    this.schedule();
  }
  private useTyped(offset: number): void {
    if (!this.typedCandidate || this.typedCandidate.start > offset) return;
    this.formation.add(this.typedCandidate);
    this.typedCandidate = undefined;
  }
  private schedule(): void {
    if (
      this.closed ||
      this.paused ||
      !this.queue.length ||
      this.controller ||
      this.stopTimer ||
      this.calls.size
    )
      return;
    this.stopTimer = this.options.scheduler.after(600, () => {
      this.stopTimer = undefined;
      void this.decide();
    });
  }
  private async decide(): Promise<void> {
    const pending = this.queue[0];
    if (!pending || this.closed) return;
    if (!pending.order) this.useTyped(pending.offset);
    const { ports } = this.options;
    const formed = pending.order
      ? { kind: 'order', order: pending.order }
      : this.formation.inspect(pending.offset, ports.now());
    if (formed.kind === 'wait') return;
    if (formed.kind === 'duplicate') {
      this.queue.shift();
      this.schedule();
      return;
    }
    if (!formed.order || formed.kind === 'clarify') {
      this.finish(pending.id, ports.strings.clarify);
      return;
    }
    await this.requestDecision(pending, formed.order);
  }
  private async requestDecision(pending: PendingClient, order: ClientOrder): Promise<void> {
    const { ports, input } = this.options;
    const folderChoice = pending.folderChoice ?? this.matchFolderChoice(order.text);
    if (folderChoice === '') {
      this.formation.reserve(order, pending.offset);
      this.askFolderChoice(pending.id, this.folderChoice!.candidates, []);
      return;
    }
    const revision = this.formation.revision;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const step = await ports.model.turn(
        {
          instructions: ports.instructions,
          task: ports.task,
          summary: ports.envelope(
            JSON.stringify({
              order,
              identity: this.identity(pending),
              state: input.stateBrief,
              ...(folderChoice ? { folderChoice } : {}),
            }),
          ),
          exchanges: pending.exchanges,
          tools: [...(input.tools ?? []), clarifyTool],
        },
        controller.signal,
      );
      if (this.closed || this.paused || controller.signal.aborted) return;
      if (!pending.order && revision !== this.formation.revision) return;
      if (folderChoice) pending.folderChoice = folderChoice;
      this.folderChoice = undefined;
      this.dispatch({ step, pending, order });
    } catch {
      if (!this.closed && !this.paused && !controller.signal.aborted)
        this.finish(pending.id, ports.strings.clarify);
    } finally {
      this.controller = undefined;
      this.schedule();
    }
  }
  private matchFolderChoice(reply: string) {
    const choice = this.folderChoice;
    if (!choice) return;
    const workingFolder = requestedFolder(reply, choice.candidates);
    if (workingFolder === '') return '' as const;
    if (workingFolder) return { ...choice, workingFolder };
  }
  private identity(pending: PendingClient): string {
    return `client:${this.session}:${pending.id}`;
  }
  private dispatch(candidate: {
    step: ModelStep;
    pending: PendingClient;
    order: ClientOrder;
  }): void {
    const { step, pending, order } = candidate;
    const { ports, input } = this.options;
    const calls = step.toolCalls;
    if (!calls.length) {
      this.formation.reserve(order);
      this.finish(
        pending.id,
        step.text || pending.exchanges.length
          ? ports.envelope(
              JSON.stringify({
                results: pending.exchanges.flatMap((e) => e.results),
                text: step.text,
              }),
            )
          : ports.strings.clarify,
      );
      return;
    }
    if (
      calls.some(
        (call) =>
          call.name === clarifyTool.name ||
          !input.tools?.some((tool) => tool.name === call.name) ||
          !ports.validate(call.name, call.input),
      )
    ) {
      this.finish(pending.id, ports.strings.clarify);
      return;
    }
    this.formation.reserve(order);
    pending.order = order;
    const responseId = `${this.identity(pending)}:${pending.exchanges.length}`;
    const round: ClientRound = { step, results: [], remaining: calls.length };
    if (this.callTimeoutMs > 0)
      round.cancelTimeout = this.options.scheduler.after(this.callTimeoutMs, () =>
        this.expireRound(pending.id),
      );
    this.round = round;
    this.append(
      gptProviderEvents.appendThinking,
      pending.id,
      'progress_' + responseId,
      ports.strings.progress,
    );
    calls.forEach(({ name, input }, index) => {
      const callId = `${responseId}:${index}`;
      this.calls.set(callId, index);
      this.options.emit({
        type: 'toolRequested',
        callScope: 'gpt-live',
        callId,
        responseId,
        ...(calls.length > 1 ? { batchSize: calls.length } : {}),
        name,
        arguments: JSON.stringify(
          name === 'agent_submit' && input && typeof input === 'object' && !Array.isArray(input)
            ? {
                ...input,
                idempotency_key: `client:${pending.id}:${order.anchor}:${text(input['agent'])}`,
              }
            : input,
        ),
      });
    });
  }
  private finish(id: string, content: ExternalEnvelope | string): void {
    this.queue.shift();
    this.append(gptProviderEvents.appendCommentary, id, 'clarify_' + id, content);
    this.schedule();
  }
  result(callId: string, envelope: ExternalEnvelope): void {
    const index = this.calls.get(callId);
    const round = this.round;
    if (index === undefined || !round || this.closed) return;
    this.calls.delete(callId);
    round.results[index] = envelope;
    if (--round.remaining) return;
    round.cancelTimeout?.();
    this.round = undefined;
    const pending = this.queue[0];
    if (!pending) return;
    if (this.previewFolder(pending, round)) return;
    pending.exchanges.push({ response: round.step, results: round.results });
    this.schedule();
  }
  private previewFolder(pending: PendingClient, round: ClientRound): boolean {
    const choices: string[] = [];
    for (const [index, call] of round.step.toolCalls.entries()) {
      if (call.name !== 'agent_working_folder') continue;
      const result = folderPreview(round.results[index]);
      if (typeof result['workingFolder'] === 'string') {
        const path = result['workingFolder'];
        const line = this.options.ports.strings.workingFolder?.replace(
          '{workingFolder}',
          () => path,
        );
        this.append(
          gptProviderEvents.appendCommentary,
          pending.id,
          `working_folder_${pending.exchanges.length}_${index}`,
          this.options.ports.envelope(JSON.stringify({ workingFolder: path, text: line })),
        );
      }
      if (Array.isArray(result['candidates']))
        choices.push(
          ...result['candidates'].filter((item): item is string => typeof item === 'string'),
        );
    }
    if (!choices.length || !pending.order) return false;
    this.formation.reserve(pending.order, pending.offset);
    const candidates = [...new Set(choices)];
    this.folderChoice = { order: pending.folderChoice?.order ?? pending.order, candidates };
    this.askFolderChoice(pending.id, candidates, [
      ...pending.exchanges.flatMap((e) => e.results),
      ...round.results,
    ]);
    return true;
  }
  private askFolderChoice(id: string, candidates: string[], results: ExternalEnvelope[]): void {
    const line = this.options.ports.strings.folderChoices?.replace('{candidates}', () =>
      folderLabels(candidates).join(', '),
    );
    this.finish(
      id,
      this.options.ports.envelope(JSON.stringify({ candidates, text: line, results })),
    );
  }
  private expireRound(id: string): void {
    for (const callId of this.calls.keys()) this.options.emit({ type: 'toolCancelled', callId });
    this.calls.clear();
    this.round = undefined;
    this.finish(id, this.options.ports.strings.clarify);
  }
  private append(
    type: typeof gptProviderEvents.appendCommentary | typeof gptProviderEvents.appendThinking,
    id: string,
    eventId: string,
    input: ExternalEnvelope | string,
  ): void {
    const contents = splitForAppend(typeof input === 'string' ? input : input.text, (text) =>
      appendContent(input, text),
    );
    contents.forEach((content, part) =>
      this.options.send(
        JSON.stringify({
          type,
          delegation_id: id,
          event_id: eventId + '_' + part,
          content,
        }),
      ),
    );
  }
  suspend(): void {
    this.paused = true;
    this.stopTimer?.();
    this.stopTimer = undefined;
    this.controller?.abort();
  }
  close(): void {
    this.closed = true;
    this.stopTimer?.();
    this.controller?.abort();
    this.queue.length = 0;
    this.round?.cancelTimeout?.();
    this.round = undefined;
    this.calls.clear();
  }
}

function folderPreview(envelope: ExternalEnvelope | undefined) {
  if (!envelope || envelope.source !== 'tool:agent_working_folder') return {};
  const parsed = object(JSON.parse(envelope.text) as unknown);
  return parsed['status'] === 'succeeded' ? object(parsed['result']) : {};
}

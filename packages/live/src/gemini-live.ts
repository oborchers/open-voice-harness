import { geminiLiveCapabilities } from './gemini-capabilities';
import { providerDiagnostic } from './provider-diagnostic';
import { geminiProviderKeys } from './provider-events';
import type {
  ExternalEnvelope,
  InjectionMode,
  LiveAdapter,
  LiveConnect,
  LiveEvent,
  LiveTool,
  LiveToolUpdate,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import type { GeminiFunctionResult, GeminiToolUpdate } from './generated/provider-contracts';
import { object, text } from './protocol';
import { geminiClosed, geminiConnectLimit, geminiSteerResult } from './gemini-events';
import { GeminiLink } from './gemini-link';
import type { GeminiInteractions } from './gemini-webrtc-provider';
import { GeminiOutput } from './gemini-output';
import { GeminiUsage } from './gemini-usage';
import { geminiDeclarations, GeminiTools } from './gemini-tools';
import { GeminiContext, geminiInputs } from './gemini-context';
import { isGeminiModel } from './gemini-models';

export { geminiLiveCapabilities } from './gemini-capabilities';

// Calls of one step arrive as separate messages within a few milliseconds.
export const geminiStepWindowMs = 150;

type Requested = Extract<LiveEvent, { type: 'toolRequested' }>;

/** Live audio, tool calls and context for one provider session. Audio goes to Google directly. */
export class GeminiLive implements LiveAdapter {
  readonly capabilities = geminiLiveCapabilities;
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private readonly link: GeminiLink;
  private readonly output = new GeminiOutput((event) => this.emit(event));
  private readonly usage = new GeminiUsage();
  private readonly tools = new GeminiTools();
  private readonly context: GeminiContext;
  private step: Requested[] = [];
  private cancelStep: (() => void) | undefined;
  private contextLimit: number | undefined;
  private declared: LiveTool[] = [];
  private steerSequence = 0;

  constructor(
    sessions: GeminiInteractions,
    private readonly scheduler: Scheduler,
  ) {
    this.link = new GeminiLink(sessions, scheduler, {
      emit: (event) => this.emit(event),
      connected: () => this.connected(),
      receive: (event) => this.receive(event),
    });
    this.context = new GeminiContext(
      scheduler,
      (frame) => this.link.send(frame),
      (ids, mode) => {
        if (mode === 'spoken') this.tools.announced();
        this.emit({ type: 'injectSent', providerGen: this.link.generation, ids, mode });
      },
    );
  }
  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: LiveEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
  connect(input: LiveConnect): void {
    const limit = geminiConnectLimit(input);
    this.close();
    this.contextLimit = limit;
    this.declared = input.tools ?? [];
    this.tools.open(input);
    this.output.open(input.providerGen);
    this.usage.reset();
    this.link.connect(input);
  }
  negotiate(offer: string, answerReady?: (sdp: string) => void): Promise<string> {
    return this.link.negotiate(offer, answerReady);
  }
  providerEvent(connection: number, data: string, more: boolean): void {
    this.link.receive(connection, data, more);
  }
  readyToneEnded(): void {
    if (this.link.open) this.context.readyToneEnded();
  }
  private connected(): void {
    this.context.connected();
    this.context.boundary();
    this.emit({ type: 'ready', providerGen: this.link.generation });
  }

  private receive(event: Record<string, unknown>): void {
    switch (event['event_type']) {
      case geminiProviderKeys.status:
        return this.status(event);
      case geminiProviderKeys.audioStarted:
        this.context.busy();
        return this.output.started();
      case geminiProviderKeys.interrupted:
        this.context.busy();
        return this.output.interrupted();
      case geminiProviderKeys.transcriptStarted:
        if (this.output.source(event) === 'user') this.userInput();
        return;
      case geminiProviderKeys.transcriptDelta:
        return this.output.transcript(event);
      case geminiProviderKeys.functionCall:
        return this.toolCall(event);
      case geminiProviderKeys.cancelled:
      case geminiProviderKeys.completed:
        return this.ended('transport_closed');
      case 'error':
        return this.providerError(event);
    }
  }
  private userInput(): void {
    this.tools.newInput();
    this.context.userInput();
  }
  private status(event: Record<string, unknown>): void {
    const report = event['usage'];
    if (report) {
      const usage = this.usage.report(report, this.link.model, this.contextLimit);
      if (usage) this.emit({ type: 'usage', providerGen: this.link.generation, ...usage });
      if (!this.link.active) return;
    }
    const status = event['status'];
    if (status === 'in_progress') this.context.busy();
    else if (status === 'idle') {
      this.output.ended();
      this.context.boundary();
    } else if (status === 'requires_action') this.awaitingTools();
    else if (status === 'failed') this.ended('provider_failed');
    else if (status === 'completed' || status === 'cancelled') this.ended('transport_closed');
  }
  /** The model waits for a running tool. Its progress may be said; queued context stays held. */
  private awaitingTools(): void {
    this.output.ended();
    if (this.tools.hasPending) this.context.boundary();
  }
  private providerError(event: Record<string, unknown>): void {
    // A refused command leaves the session usable.
    const code = this.link.open ? 'provider_observation' : 'provider_error';
    this.link.error(code, code, providerDiagnostic(event['error']));
  }
  private toolCall(event: Record<string, unknown>): void {
    const { event: requested, reply } = this.tools.request(
      event,
      this.link.generation,
      this.output.responseId,
    );
    if (reply) this.deliverResult(reply);
    if (!requested) return;
    this.context.tools(true);
    this.step.push(requested);
    this.cancelStep?.();
    this.cancelStep = this.scheduler.after(geminiStepWindowMs, () => this.requestStep());
  }
  /** The server orders and checks the calls of one step together, so it gets them as one batch. */
  private requestStep(): void {
    const step = this.dropStep();
    for (const event of step)
      this.emit(step.length > 1 ? { ...event, batchSize: step.length } : event);
  }
  private dropStep(): Requested[] {
    this.cancelStep?.();
    this.cancelStep = undefined;
    const step = this.step;
    this.step = [];
    return step;
  }

  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode, admit?: () => boolean): void {
    if (!this.link.active) throw new Error('Provider is disconnected');
    this.context.inject(input, mode, admit);
  }
  appendAssistant(
    input: ExternalEnvelope | undefined,
    answer: ExternalEnvelope,
    reply?: ProfileText,
  ): boolean {
    if (!this.link.active) return false;
    this.context.appendAssistant(input, answer, reply);
    return true;
  }
  sendText(input: ExternalEnvelope, _reply?: ProfileText, context?: ProfileText): boolean {
    if (!this.link.open) return false;
    this.userInput();
    const texts = context ? [context, input.text] : [input.text];
    return geminiInputs(texts).every((frame) => this.link.send(frame));
  }
  activity(speaking: boolean): void {
    this.context.activity(speaking);
  }
  toolProgress(progress: ProfileText): void {
    if (!this.context.canSpeak) return;
    this.context.busy();
    for (const frame of geminiInputs([progress], 'queue')) this.link.send(frame);
  }
  submitToolResult(
    id: string,
    envelope: ExternalEnvelope,
    providerGen = this.link.generation,
  ): void {
    const current = this.link.active && providerGen === this.link.generation;
    const frames = current ? this.tools.result(text(id), envelope) : [];
    if (!frames.length) {
      const resultId = envelope.id;
      const dropped = { callId: id, resultId, providerGen, outcome: 'dropped' as const };
      return this.emit({ type: 'toolResultDelivery', ...dropped });
    }
    this.context.busy();
    this.context.tools(this.tools.hasPending);
    for (const frame of frames) this.deliverResult(frame);
  }
  /** A refusal of an invalid call names no result, so it leaves no evidence. */
  private deliverResult(frame: GeminiFunctionResult): void {
    const resultId = text(object(frame.result)['id']);
    const ref = { callId: frame.call_id, resultId, providerGen: this.link.generation };
    this.link.deliver(frame, resultId ? ref : undefined);
  }
  updateTools(tools: LiveTool[]): LiveToolUpdate {
    if (!this.link.open || !isGeminiModel(this.link.model)) return 'next-call';
    const frame: GeminiToolUpdate = {
      event_type: geminiProviderKeys.updateInteraction,
      tools: geminiDeclarations(tools),
    };
    if (!this.link.send(frame)) return 'next-call';
    this.declared = tools;
    this.tools.offer(this.declared);
    return 'sent';
  }
  steer(
    instruction: ProfileText,
    context?: { interruptionId: string; responseId: string | null },
  ): boolean {
    const transportResult = this.context.available
      ? geminiInputs([instruction], 'silent').every((frame) => this.link.send(frame))
        ? 'accepted'
        : 'rejected'
      : 'unavailable';
    this.emit(
      geminiSteerResult(
        this.link.generation,
        ++this.steerSequence,
        instruction,
        context,
        transportResult,
      ),
    );
    return transportResult === 'accepted';
  }
  cancelResponse(): void {
    /* Google detects interruptions itself. A manual stop is local only. */
  }
  private ended(reason: string): void {
    this.link.forget();
    this.close(reason);
  }
  close(reason = 'close_requested'): void {
    if (!this.link.active) return;
    const providerGen = this.link.generation;
    // No end of the answer is reported: the session ends, whatever the answer had reached.
    this.context.close();
    this.dropStep();
    this.tools.clear();
    this.link.close();
    this.emit(geminiClosed(providerGen, reason));
  }
}

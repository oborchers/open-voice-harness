import { providerDiagnostic, type ProviderDiagnostic } from './provider-diagnostic';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import { geminiProviderKeys } from './provider-events';
import type {
  AudioPacket,
  ExternalEnvelope,
  InjectionMode,
  LiveAdapter,
  LiveCapabilities,
  LiveConnect,
  LiveEvent,
  LiveSocketFactory,
  PlaybackProgress,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import { object, text } from './protocol';
import {
  gemini4LiveContext,
  geminiInstructionLimit,
  assertLiveInstructionLimit,
  startupInstructionBudget,
} from './instruction-budget';
import { GeminiInput } from './gemini-media';
import { geminiUsage } from './gemini-usage';
import { GeminiTools } from './gemini-tools';
import { geminiRestoration } from './gemini-setup';
import { GeminiSession } from './gemini-session';
import { GeminiContext, geminiContent } from './gemini-context';

export const geminiLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['provider', 'local'],
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'native',
  protocolRevision: 'ovh.gemini.v1',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'supported',
  contextInjection: 'unacknowledged',
  contextLimit: gemini4LiveContext,
  contextCompression: true,
  autoRollover: 'unsupported',
};

/** Live audio, tool calls and context for one provider session. */
export class GeminiLive implements LiveAdapter {
  readonly capabilities = geminiLiveCapabilities;
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private active = false;
  private readonly session: GeminiSession;
  private restoration: ReturnType<typeof geminiRestoration>;
  private generation = 0;
  private model = '';
  private contextLimit: number | undefined;
  private segment = 0;
  private position = 0;
  private turn = 0;
  private turnStart = 0;
  private turnInterrupted = false;
  private generationEnd: number | undefined;
  private inputTurn = -1;
  private inputBoundary = true;
  private inputAtOutput: number | undefined;
  private modelSeen = false;
  private localActivity = false;
  private activitySeen = false;
  private speaking = false;
  private prefix = '';
  private outputActive = false;
  private input = new GeminiInput();
  private readonly tools = new GeminiTools((event) => this.emit(event));
  private readonly context: GeminiContext;
  private steerSequence = 0;
  constructor(factory: LiveSocketFactory, scheduler: Scheduler) {
    this.session = new GeminiSession(factory, scheduler, {
      receive: (data) => this.receive(data),
      diagnostic: (detail) => this.observeError('provider_observation', detail),
      canResume: () => this.context.available && !this.outputActive && !this.tools.hasPending,
      renewed: (event) => {
        if (event.phase === 'started') {
          this.context.busy();
          this.prefix = '';
          this.input = new GeminiInput();
        }
        this.emit(event);
      },
      ended: (reason, closeCode) => this.ended(reason, closeCode),
    });
    this.context = new GeminiContext(
      scheduler,
      (frame) => this.send(frame),
      (ids, mode) => {
        if (mode === 'spoken') this.session.invalidateHandle();
        this.emit({ type: 'injectSent', providerGen: this.generation, ids, mode });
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
  updateTools(tools: NonNullable<LiveConnect['tools']>) {
    return this.session.updateTools(tools);
  }
  connect(input: LiveConnect): void {
    if (!input.model) throw new LiveConnectionRejected('Gemini requires a model');
    if (input.hostedTools?.length || input.options !== undefined)
      throw new LiveConnectionRejected('Gemini supports local tools only');
    const limit = geminiInstructionLimit(input.model);
    if (limit !== undefined)
      assertLiveInstructionLimit(
        'gemini-live',
        input.instructions + (input.historyBoundary ?? ''),
        startupInstructionBudget(
          'gemini-live',
          limit,
          input.tools ?? [],
          input.contextRenewalRatio,
        ),
      );
    this.close();
    this.generation = input.providerGen;
    this.model = input.model;
    this.contextLimit = limit;
    this.tools.open(input);
    this.active = true;
    this.input = new GeminiInput();
    this.position = this.segment = this.turn = this.turnStart = 0;
    this.turnInterrupted = this.speaking = false;
    this.generationEnd = undefined;
    this.inputTurn = -1;
    this.inputBoundary = true;
    this.inputAtOutput = undefined;
    this.modelSeen = false;
    this.localActivity = input.interruptionSource === 'local';
    this.activitySeen = false;
    this.prefix = '';
    this.restoration = geminiRestoration(input);
    this.session.connect(input);
  }
  private send(value: object): boolean {
    if (this.session.send(value)) return true;
    this.error('provider_backpressure');
    return false;
  }
  private error(code: string, diagnostic?: ProviderDiagnostic): void {
    if (this.session.renewing) {
      if (diagnostic) this.observeError('provider_observation', diagnostic);
      this.session.setupFailed();
      return;
    }
    this.observeError(code, diagnostic);
  }
  private observeError(code: string, diagnostic?: ProviderDiagnostic): void {
    this.emit({ type: 'error', providerGen: this.generation, code, message: code, ...diagnostic });
  }
  private setupComplete(): void {
    const resumed = this.session.renewing;
    const initialContext = this.restoration;
    this.restoration = undefined;
    const initialFrame = resumed
      ? this.localActivity && this.speaking
        ? this.activityFrame(true)
        : undefined
      : initialContext;
    if (initialFrame && !this.session.send(initialFrame)) {
      this.session.setupFailed();
      return;
    }
    this.context.boundary();
    this.session.setupComplete();
    if (!resumed) this.emit({ type: 'ready', providerGen: this.generation });
  }
  private receive(data: string): void {
    try {
      const event = object(JSON.parse(data));
      if (event['error']) {
        this.error('provider_error', providerDiagnostic(event['error']));
        return;
      }
      if (event[geminiProviderKeys.setupComplete] && !this.session.ready) this.setupComplete();
      if (!this.session.ready) return;
      if (event[geminiProviderKeys.usageMetadata]) {
        this.emit({
          type: 'usage',
          providerGen: this.generation,
          ...geminiUsage(event[geminiProviderKeys.usageMetadata], this.model, this.contextLimit),
        });
        if (!this.active) return;
      }
      const tools = () => this.toolEvents(event);
      const content = event[geminiProviderKeys.serverContent];
      if (content) this.content(object(content), tools);
      else tools();
      this.sessionEvents(event);
    } catch {
      this.error('invalid_provider_event');
    }
  }
  private toolEvents(event: { [key: string]: unknown }): void {
    if (event[geminiProviderKeys.toolCall]) {
      this.session.invalidateHandle();
      this.tools.request(event[geminiProviderKeys.toolCall], this.generation, this.responseId());
      this.context.tools(this.tools.hasPending);
    }
    if (event[geminiProviderKeys.toolCallCancellation]) {
      this.session.invalidateHandle();
      this.tools.cancel(event[geminiProviderKeys.toolCallCancellation], this.generation);
      this.context.tools(this.tools.hasPending);
    }
  }
  private sessionEvents(event: { [key: string]: unknown }): void {
    if (event[geminiProviderKeys.sessionResumptionUpdate])
      this.session.update(event[geminiProviderKeys.sessionResumptionUpdate]);
    if (event[geminiProviderKeys.goAway]) this.session.goAway(event[geminiProviderKeys.goAway]);
    this.session.boundary();
  }

  private busy(user = false): void {
    this.session.invalidateHandle();
    if (user) this.context.userInput();
    else this.context.busy();
  }
  private content(content: { [key: string]: unknown }, tools: () => void): void {
    if (content['interrupted'] === true) {
      this.outputActive = false;
      this.turnInterrupted = true;
      this.observeInput();
      this.busy();
      this.emit({
        type: 'outputInterrupted',
        providerGen: this.generation,
        observation: 'observed',
      });
    }
    this.transcriptions(content);
    tools();
    const parts = object(content['modelTurn'])['parts'];
    if (Array.isArray(parts) && content['interrupted'] !== true) {
      this.busy();
      for (const part of parts) {
        const blob = object(object(part)['inlineData']);
        if (text(blob['mimeType']).startsWith('audio/pcm')) this.audio(text(blob['data']));
      }
    }
    if (content['generationComplete'] === true || this.turnInterrupted)
      this.generationEnd ??= this.position;
    if (content['turnComplete'] === true)
      this.completeTurn(content['interactionStatus'] === 'IN_PROGRESS');
  }
  private completeTurn(processing: boolean): void {
    this.outputActive = false;
    this.outputTurn(this.turnInterrupted);
    this.turnStart = this.position;
    if (processing) this.busy();
    else {
      this.context.boundary(this.turnInterrupted);
      // Use idle as an input boundary only when the browser has never signaled speech.
      if (!this.localActivity && !this.activitySeen && !this.turnInterrupted && this.modelSeen)
        this.observeInput();
    }
    this.modelSeen = false;
    this.turnInterrupted = false;
    this.generationEnd = undefined;
    this.turn++;
    this.emit({ type: 'outputEnded', providerGen: this.generation, observation: 'observed' });
  }
  private outputTurn(interrupted: boolean): void {
    this.emit({
      type: 'outputTurn',
      providerGen: this.generation,
      responseId: this.responseId(),
      startPosition: this.turnStart,
      endPosition: this.generationEnd ?? this.position,
      interrupted,
    });
  }
  private transcriptions(content: { [key: string]: unknown }): void {
    if (text(object(content['interimInputTranscription'])['text'])) {
      this.observeInput();
      this.busy(true);
      this.emit({ type: 'userActivity', providerGen: this.generation, observation: 'observed' });
    }
    for (const [field, role] of [
      ['inputTranscription', 'user'],
      ['outputTranscription', 'assistant'],
    ] as const) {
      const delta = text(object(content[field])['text']);
      if (delta) {
        this.busy(role === 'user');
        if (role === 'assistant') this.modelOutput();
        this.emit({
          type: 'transcript',
          providerGen: this.generation,
          role,
          text: delta,
          ...(role === 'assistant'
            ? { responseId: this.responseId() }
            : { inputId: this.inputId() }),
        });
      }
    }
  }
  private responseId(): string {
    return `gemini_${this.generation}_${this.turn}`;
  }
  private modelOutput(): void {
    if (this.modelSeen) return;
    this.modelSeen = true;
    this.inputAtOutput = this.inputBoundary ? this.inputTurn + 1 : this.inputTurn;
  }
  private observeInput(): void {
    // Keep an input that already started during the model's output.
    if (this.inputAtOutput === this.inputTurn) this.inputBoundary = true;
  }
  private inputId(): string {
    if (this.inputBoundary) this.inputTurn++;
    this.inputBoundary = false;
    return `gemini_${this.generation}_${this.inputTurn}_in`;
  }
  private audio(value: string): void {
    const raw = atob(value);
    if (!raw.length || raw.length % 2) throw new Error('Invalid Gemini PCM');
    this.modelOutput();
    if (!this.outputActive) {
      this.outputActive = true;
      this.emit({ type: 'outputStarted', providerGen: this.generation, observation: 'observed' });
    }
    // The relay's AudioHeader permits at most one second per packet.
    for (let offset = 0; offset < raw.length; offset += 48000) {
      const chunk = raw.slice(offset, offset + 48000);
      this.emit({
        type: 'audio',
        providerGen: this.generation,
        segment: this.segment++,
        position: this.position,
        audio: btoa(chunk),
        responseId: this.responseId(),
        turnId: this.turn,
        attribution: 'unknown',
      });
      this.position += chunk.length / 2;
    }
  }
  sendAudio(frame: AudioPacket): boolean {
    if (frame.header.providerGen !== this.generation) return false;
    if (this.session.renewing)
      this.session.dropInput((frame.samples.length * 1000) / frame.header.sampleRate);
    if (!this.session.ready) return false;
    const data = this.input.convert(frame.samples);
    if (this.localActivity && !this.speaking) {
      // 200 ms at 16 kHz PCM16. Provider padding settings do not affect local detection.
      this.prefix = (this.prefix + atob(data)).slice(-6400);
      return true;
    }
    return !data || this.sendInputAudio(data);
  }
  private sendInputAudio(data: string): boolean {
    // The microphone also streams room tone. The browser's activity signal
    // identifies speech in both provider and local detection modes.
    if (this.speaking) this.busy(true);
    return this.send({
      [geminiProviderKeys.realtimeInput]: { audio: { data, mimeType: 'audio/pcm;rate=16000' } },
    });
  }
  sendText(input: ExternalEnvelope): boolean {
    if (!this.session.ready) return false;
    this.busy(true);
    return this.send({ [geminiProviderKeys.realtimeInput]: { text: input.text } });
  }
  appendAssistant(input: ExternalEnvelope, answer: ExternalEnvelope, reply?: ProfileText): boolean {
    if (!this.active) return false;
    this.context.appendAssistant(input, answer, reply);
    return true;
  }
  activity(speaking: boolean): void {
    if ((!this.session.ready && !this.session.renewing) || this.speaking === speaking) return;
    this.context.activity(speaking);
    this.speaking = speaking;
    if (speaking) {
      this.activitySeen = true;
      this.inputBoundary = true;
      this.session.invalidateHandle();
    }
    if (!this.session.ready || !this.localActivity || !this.send(this.activityFrame(speaking)))
      return;
    if (speaking && this.prefix) this.sendInputAudio(btoa(this.prefix));
    this.prefix = '';
  }
  private activityFrame(speaking: boolean): object {
    return {
      [geminiProviderKeys.realtimeInput]: speaking ? { activityStart: {} } : { activityEnd: {} },
    };
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode, admit?: () => boolean): void {
    if (!this.active) throw new Error('Provider is disconnected');
    this.context.inject(input, mode, admit);
  }
  toolProgress(text: ProfileText): void {
    if (!this.session.ready || !this.context.canSpeak || !this.tools.canSpeakWhilePending) return;
    this.busy();
    this.send({ [geminiProviderKeys.realtimeInput]: { text } });
  }
  submitToolResult(id: string, envelope: ExternalEnvelope, providerGen = this.generation): void {
    if (!this.session.ready || providerGen !== this.generation) return;
    const frame = this.tools.result(id, envelope);
    if (!frame) return;
    this.busy();
    this.context.tools(this.tools.hasPending);
    this.send(frame);
  }
  steer(
    instruction: ProfileText,
    context?: { interruptionId: string; responseId: string | null },
  ): boolean {
    const transportResult = this.context.available
      ? this.send(geminiContent([{ text: instruction }], false))
        ? 'accepted'
        : 'rejected'
      : 'unavailable';
    this.emit({
      type: 'steerResult',
      providerGen: this.generation,
      interruptionId: context?.interruptionId ?? null,
      responseId: context?.responseId ?? null,
      eventId: `steer_${++this.steerSequence}`,
      instruction,
      bytes: new TextEncoder().encode(instruction).length,
      transportResult,
      providerAcceptance: 'unknown',
    });
    return transportResult === 'accepted';
  }
  reportPlayed(_progress: PlaybackProgress): void {
    /* Local ledger owns playback evidence. */
  }
  cancelResponse(): void {
    /* Provider VAD interrupts. Manual stop is local only. */
  }
  private ended(reason: string, closeCode?: number): void {
    if (!this.active) return;
    this.active = false;
    if (this.position > this.turnStart) this.outputTurn(true);
    this.outputActive = false;
    this.context.close();
    this.tools.clear();
    this.emit({
      type: 'closed',
      providerGen: this.generation,
      reason,
      ...(closeCode === undefined ? {} : { closeCode }),
    });
  }
  close(reason = 'close_requested'): void {
    this.session.close(reason);
  }
}

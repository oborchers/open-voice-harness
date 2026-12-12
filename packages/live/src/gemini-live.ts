import { geminiProviderKeys } from './provider-events';
import type {
  AudioPacket,
  ExternalEnvelope,
  InjectionMode,
  LiveAdapter,
  LiveCapabilities,
  LiveConnect,
  LiveEvent,
  LiveSocket,
  LiveSocketFactory,
  PlaybackProgress,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import { object, text } from './protocol';
import { GeminiInput } from './gemini-media';
import { geminiUsage } from './gemini-usage';
import { GeminiTools } from './gemini-tools';
import { geminiSetup } from './gemini-setup';
import { GeminiContext, geminiContent } from './gemini-context';

export const geminiLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['provider', 'local'],
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'native',
  protocolRevision: 'ovh.gemini.experimental.v1',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'unsupported',
  contextInjection: 'unacknowledged',
  contextLimit: 131072,
  autoRollover: 'unsupported',
};

/** Live audio, tool calls and context for one provider session. */
export class GeminiLive implements LiveAdapter {
  readonly capabilities = geminiLiveCapabilities;
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private socket: LiveSocket | undefined;
  private active = false;
  private ready = false;
  private token = 0;
  private generation = 0;
  private segment = 0;
  private position = 0;
  private turn = 0;
  private turnStart = 0;
  private turnInterrupted = false;
  private localActivity = false;
  private speaking = false;
  private prefix = '';
  private outputActive = false;
  private input = new GeminiInput();
  private readonly tools = new GeminiTools((event) => this.emit(event));
  private readonly context: GeminiContext;
  private steerSequence = 0;
  constructor(
    private readonly factory: LiveSocketFactory,
    scheduler: Scheduler,
  ) {
    this.context = new GeminiContext(
      scheduler,
      (frame) => this.send(frame),
      (ids, mode) => this.emit({ type: 'injectSent', providerGen: this.generation, ids, mode }),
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
    if (!input.model || !input.voice)
      throw new Error('Experimental Gemini requires a model and a voice');
    if (input.hostedTools?.length || input.delegation)
      throw new Error('Experimental Gemini supports local tools only');
    this.close();
    this.generation = input.providerGen;
    this.tools.open(input);
    this.active = true;
    this.input = new GeminiInput();
    this.position = this.segment = this.turn = this.turnStart = 0;
    this.turnInterrupted = this.speaking = false;
    this.localActivity = input.interruptionSource === 'local';
    this.prefix = '';
    const token = ++this.token;
    this.socket = this.factory.open({
      open: () => {
        if (token !== this.token || !this.active) return;
        this.send(geminiSetup(input));
      },
      message: (data) => {
        if (token === this.token && this.active) this.receive(data);
      },
      closed: () => {
        if (token === this.token) this.ended('transport_closed');
      },
      error: () => {
        if (token === this.token && this.active) this.error('transport_error');
      },
    });
  }
  private send(value: object): boolean {
    if (this.socket?.send(JSON.stringify(value))) return true;
    this.error('provider_backpressure');
    return false;
  }
  private error(code: string): void {
    this.emit({ type: 'error', providerGen: this.generation, code, message: code });
  }
  private receive(data: string): void {
    try {
      const event = object(JSON.parse(data));
      if (event['error']) {
        this.error('provider_error');
        return;
      }
      if (event[geminiProviderKeys.usageMetadata]) {
        this.emit({
          type: 'usage',
          providerGen: this.generation,
          ...geminiUsage(event[geminiProviderKeys.usageMetadata]),
        });
        if (!this.active) return;
      }
      if (event[geminiProviderKeys.setupComplete]) {
        this.ready = true;
        this.context.boundary();
        this.emit({ type: 'ready', providerGen: this.generation });
      }
      if (event[geminiProviderKeys.toolCall] && this.ready) {
        this.tools.request(event[geminiProviderKeys.toolCall], this.generation, this.responseId());
        this.context.tools(this.tools.hasPending);
      }
      if (event[geminiProviderKeys.toolCallCancellation] && this.ready) {
        this.tools.cancel(event[geminiProviderKeys.toolCallCancellation], this.generation);
        this.context.tools(this.tools.hasPending);
      }
      if (event[geminiProviderKeys.serverContent])
        this.content(object(event[geminiProviderKeys.serverContent]));
    } catch {
      this.error('invalid_provider_event');
    }
  }
  private content(content: { [key: string]: unknown }): void {
    if (content['interrupted'] === true) {
      this.outputActive = false;
      this.turnInterrupted = true;
      this.context.busy();
      this.emit({
        type: 'outputInterrupted',
        providerGen: this.generation,
        observation: 'observed',
      });
    }
    this.transcriptions(content);
    const parts = object(content['modelTurn'])['parts'];
    if (Array.isArray(parts) && content['interrupted'] !== true) {
      this.context.busy();
      for (const part of parts) {
        const blob = object(object(part)['inlineData']);
        if (text(blob['mimeType']).startsWith('audio/pcm')) this.audio(text(blob['data']));
      }
    }
    if (content['turnComplete'] === true) {
      this.outputActive = false;
      this.emit({
        type: 'outputTurn',
        providerGen: this.generation,
        responseId: this.responseId(),
        startPosition: this.turnStart,
        endPosition: this.position,
        interrupted: this.turnInterrupted,
      });
      this.turnStart = this.position;
      if (content['interactionStatus'] === 'IN_PROGRESS') this.context.busy();
      else this.context.boundary(this.turnInterrupted);
      this.turnInterrupted = false;
      this.turn++;
      this.emit({ type: 'outputEnded', providerGen: this.generation, observation: 'observed' });
    }
  }
  private transcriptions(content: { [key: string]: unknown }): void {
    if (text(object(content['interimInputTranscription'])['text'])) this.context.userInput();
    for (const [field, role] of [
      ['inputTranscription', 'user'],
      ['outputTranscription', 'assistant'],
    ] as const) {
      const delta = text(object(content[field])['text']);
      if (delta) {
        if (role === 'user') this.context.userInput();
        else this.context.busy();
        this.emit({
          type: 'transcript',
          providerGen: this.generation,
          role,
          text: delta,
          ...(role === 'assistant' ? { responseId: this.responseId() } : {}),
        });
      }
    }
  }
  private responseId(): string {
    return `gemini_${this.generation}_${this.turn}`;
  }
  private audio(value: string): void {
    const raw = atob(value);
    if (!raw.length || raw.length % 2) throw new Error('Invalid Gemini PCM');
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
        attribution: 'unknown',
      });
      this.position += chunk.length / 2;
    }
  }
  sendAudio(frame: AudioPacket): boolean {
    if (!this.ready || !this.active || frame.header.providerGen !== this.generation) return false;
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
    if (this.speaking) this.context.userInput();
    return this.send({
      [geminiProviderKeys.realtimeInput]: { audio: { data, mimeType: 'audio/pcm;rate=16000' } },
    });
  }
  sendText(input: ExternalEnvelope): boolean {
    if (!this.active || !this.ready) return false;
    this.context.userInput();
    return this.send({ [geminiProviderKeys.realtimeInput]: { text: input.text } });
  }
  activity(speaking: boolean): void {
    if (!this.ready || !this.active) return;
    this.context.activity(speaking);
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    if (!this.localActivity) return;
    if (
      !this.send({
        [geminiProviderKeys.realtimeInput]: speaking ? { activityStart: {} } : { activityEnd: {} },
      })
    )
      return;
    if (speaking && this.prefix) this.sendInputAudio(btoa(this.prefix));
    this.prefix = '';
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): void {
    if (!this.active) throw new Error('Provider is disconnected');
    this.context.inject(input, mode);
  }
  submitToolResult(id: string, envelope: ExternalEnvelope, providerGen = this.generation): void {
    if (!this.ready || providerGen !== this.generation) return;
    const frame = this.tools.result(id, envelope);
    if (!frame) return;
    this.context.busy();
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
  private ended(reason: string): void {
    if (!this.active) return;
    this.active = this.ready = this.outputActive = false;
    this.context.close();
    this.tools.clear();
    this.emit({ type: 'closed', providerGen: this.generation, reason });
  }
  close(reason = 'close_requested'): void {
    ++this.token;
    const socket = this.socket;
    this.socket = undefined;
    this.ended(reason);
    socket?.close();
  }
}

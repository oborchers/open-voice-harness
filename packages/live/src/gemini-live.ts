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
import { GeminiBudget } from './gemini-budget';

export const geminiLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['provider', 'local'],
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'none',
  protocolRevision: 'ovh.gemini.experimental.v1',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'unsupported',
  contextInjection: 'unsupported',
  contextLimit: 131072,
  autoRollover: 'unsupported',
};

/** Live audio and user text. No tools, restoration, context injection or resume. */
export class GeminiLive implements LiveAdapter {
  readonly capabilities = geminiLiveCapabilities;
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private cancelBudget: (() => void) | undefined;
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
  constructor(
    private readonly factory: LiveSocketFactory,
    scheduler: Scheduler,
    private readonly budget = new GeminiBudget(scheduler),
  ) {}
  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: LiveEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
  connect(input: LiveConnect): void {
    if (input.model !== 'gemini-4-live' || !input.voice)
      throw new Error('Experimental Gemini requires gemini-4-live and a voice');
    if (input.tools?.length || input.hostedTools?.length || input.delegation)
      throw new Error('Experimental Gemini does not support tools or delegation');
    this.close();
    this.generation = input.providerGen;
    this.cancelBudget = this.budget.subscribe((reason) => {
      this.emit({ type: 'sessionLimit', providerGen: this.generation, reason });
      this.close(reason);
    });
    if (!this.budget.start()) return;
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
        this.send({
          setup: {
            model: `models/${input.model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice } },
              },
            },
            systemInstruction: { parts: [{ text: input.instructions }] },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
              automaticActivityDetection: this.localActivity
                ? { disabled: true }
                : {
                    startOfSpeechSensitivity: `START_SENSITIVITY_${(input.startSensitivity ?? 'low').toUpperCase()}`,
                    endOfSpeechSensitivity: `END_SENSITIVITY_${(input.endSensitivity ?? 'high').toUpperCase()}`,
                    prefixPaddingMs: input.prefixPaddingMs ?? 100,
                    silenceDurationMs: input.silenceDurationMs ?? 300,
                  },
            },
          },
        });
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
      if (event['usageMetadata']) {
        const details = this.budget.usage(event['usageMetadata']);
        this.emit({ type: 'usage', providerGen: this.generation, seconds: null, details });
        this.budget.check();
        if (!this.active) return;
      }
      if (event['setupComplete']) {
        this.ready = true;
        this.emit({ type: 'ready', providerGen: this.generation });
      }
      if (event['serverContent']) this.content(object(event['serverContent']));
    } catch {
      this.error('invalid_provider_event');
    }
  }
  private content(content: { [key: string]: unknown }): void {
    if (content['interrupted'] === true) {
      this.outputActive = false;
      this.turnInterrupted = true;
      this.emit({
        type: 'outputInterrupted',
        providerGen: this.generation,
        observation: 'observed',
      });
    }
    for (const [field, role] of [
      ['inputTranscription', 'user'],
      ['outputTranscription', 'assistant'],
    ] as const) {
      const delta = text(object(content[field])['text']);
      if (delta)
        this.emit({
          type: 'transcript',
          providerGen: this.generation,
          role,
          text: delta,
          ...(role === 'assistant' ? { responseId: `gemini_${this.generation}_${this.turn}` } : {}),
        });
    }
    const parts = object(content['modelTurn'])['parts'];
    if (Array.isArray(parts) && content['interrupted'] !== true)
      for (const part of parts) {
        const blob = object(object(part)['inlineData']);
        if (text(blob['mimeType']).startsWith('audio/pcm')) this.audio(text(blob['data']));
      }
    if (content['turnComplete'] === true) {
      this.outputActive = false;
      this.emit({
        type: 'outputTurn',
        providerGen: this.generation,
        responseId: `gemini_${this.generation}_${this.turn}`,
        startPosition: this.turnStart,
        endPosition: this.position,
        interrupted: this.turnInterrupted,
      });
      this.turnStart = this.position;
      this.turnInterrupted = false;
      this.turn++;
      this.emit({ type: 'outputEnded', providerGen: this.generation, observation: 'observed' });
    }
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
    return this.send({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } });
  }
  sendText(input: ExternalEnvelope): boolean {
    return this.active && this.ready && this.send({ realtimeInput: { text: input.text } });
  }
  activity(speaking: boolean): void {
    if (!this.ready || !this.active || !this.localActivity || this.speaking === speaking) return;
    this.speaking = speaking;
    if (!this.send({ realtimeInput: speaking ? { activityStart: {} } : { activityEnd: {} } }))
      return;
    if (speaking && this.prefix) this.sendInputAudio(btoa(this.prefix));
    this.prefix = '';
  }
  inject(_input: ExternalEnvelope | ProfileText, _mode: InjectionMode): void {
    throw new Error('Experimental Gemini has no context injection');
  }
  submitToolResult(_id: string, _envelope: ExternalEnvelope): void {
    throw new Error('Experimental Gemini has no tools');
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
    this.emit({ type: 'closed', providerGen: this.generation, reason });
  }
  close(reason = 'close_requested'): void {
    ++this.token;
    this.cancelBudget?.();
    this.cancelBudget = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.ended(reason);
    socket?.close();
  }
}

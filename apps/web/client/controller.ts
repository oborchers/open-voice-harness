import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import type {
  AudioControl,
  AudioWelcome,
  ClientLink,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';
import type { WorkletEvent } from '../audio/bridge';
import type { ClientPorts, VoiceDevice } from './ports';

/** Conversation lifecycle. Browser sockets, audio and model loading are injected. */
export class VoiceClient {
  private device: VoiceDevice | undefined;
  private link: ClientLink | undefined;
  private welcome: AudioWelcome | undefined;
  private token = 0;
  private prepared = false;
  private providerReady = false;
  private lastProgress: PlaybackProgress | undefined;
  phase: 'idle' | 'starting' | 'active' | 'ending' = 'idle';
  constructor(private readonly ports: ClientPorts) {}
  async start(): Promise<void> {
    if (this.phase !== 'idle') return;
    const token = ++this.token;
    this.phase = 'starting';
    this.prepared = false;
    this.providerReady = false;
    this.ports.status('starting');
    try {
      // Called synchronously in the tap handler, before the first await.
      const device = this.ports.device({
        audio: (event) => {
          if (token === this.token) this.audio(event);
        },
        speech: (event) => {
          if (token === this.token && this.welcome)
            this.send({
              type: 'activity',
              ...this.generations(),
              speaking: event.speaking,
              probability: event.probability,
              time: event.time,
            });
        },
        state: (state) => {
          if (token === this.token && this.welcome) {
            this.send({ type: 'diagnostic', ...this.generations(), ...state });
            if (state.audioState && state.audioState !== 'running') {
              device.stop();
              this.ports.status(state.audioState);
              if (this.lastProgress)
                this.send({
                  type: 'receipt',
                  progress: {
                    ...this.lastProgress,
                    state: state.audioState,
                    status: 'uncertain',
                    evidence: {
                      attribution: 'unknown',
                      endConfirmed: false,
                      deviceKnown: false,
                      uninterrupted: false,
                    },
                  },
                });
            }
          }
        },
        error: () => {
          if (token === this.token) void this.finish('error');
        },
      });
      this.device = device;
      await device.prepare();
      if (token !== this.token) {
        await device.close();
        return;
      }
      this.link = this.ports.connect({
        open: () => {
          if (token === this.token) this.send({ type: 'hello', version: 1 });
        },
        data: (value) => {
          if (token === this.token)
            void this.receive(value, token).catch(() => this.finish('error'));
        },
        closed: () => {
          if (token === this.token) void this.finish('lost');
        },
      });
    } catch {
      if (token === this.token) await this.finish('error');
    }
  }
  private generations() {
    const w = this.welcome!;
    return { clientGen: w.clientGen, providerGen: w.providerGen, playbackEpoch: w.playbackEpoch };
  }
  private send(control: AudioControl): void {
    if (this.link && !this.link.send(JSON.stringify(control))) void this.finish('lost');
  }
  private async receive(value: string | Uint8Array, token: number): Promise<void> {
    if (typeof value !== 'string') {
      if (this.prepared) this.device?.receive(decodeAudio(value));
      return;
    }
    const event = JSON.parse(value) as AudioWelcome | LiveEvent;
    if (event.type === 'welcome') {
      this.welcome = event;
      await this.device!.configure(event);
      if (token !== this.token) return;
      this.prepared = true;
      this.ready();
    } else if (event.type === 'ready') {
      this.providerReady = true;
      this.ready();
    } else if (event.type === 'error' || event.type === 'closed') await this.finish('lost');
  }
  private ready(): void {
    if (!this.prepared || !this.providerReady || this.phase !== 'starting') return;
    this.phase = 'active';
    this.ports.status(this.welcome?.strings['ready'] ?? 'ready');
    void this.device!.play('ready').catch(() => this.finish('error'));
  }
  private audio(event: WorkletEvent): void {
    if (!this.welcome) return;
    if (event.type === 'mic') {
      if (this.phase !== 'active') return;
      const frame = encodeAudio({
        header: {
          version: 1,
          ...this.generations(),
          segment: event.segment,
          position: event.position,
          sampleRate: 24000,
          samples: event.samples.length,
        },
        samples: event.samples,
      });
      if (!this.link?.send(frame)) void this.finish('lost');
    } else if (event.type === 'stop') {
      this.welcome.playbackEpoch = event.stop.epoch;
      const progress = event.stop.progress;
      this.lastProgress = progress;
      this.send({
        type: 'clear',
        ...this.generations(),
        rendered: progress.rendered,
        discarded: progress.discarded,
      });
      this.send({ type: 'receipt', progress });
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: (event.stop.flushFrame / event.stop.sampleRate) * 1000,
        sampleRate: event.stop.sampleRate,
        requestedFrame: event.stop.requestedFrame,
        flushFrame: event.stop.flushFrame,
      });
    } else if (event.type === 'progress') {
      this.lastProgress = event.progress;
      this.send({ type: 'receipt', progress: event.progress });
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: (event.frame / event.rate) * 1000,
        sampleRate: event.rate,
        renderFrame: event.frame,
        quantumFrames: event.quantum,
        queueSamples: event.queue,
        targetMs: event.targetMs,
        underruns: event.metrics.underruns,
        rebufferings: event.metrics.rebufferings,
        backlogFaults: event.metrics.backlogFaults,
      });
      if (event.metrics.backlogFaults) this.ports.status('playback_latency_fault');
    }
  }
  stopPlayback(): void {
    this.device?.stop();
  }
  async finish(reason = 'ended'): Promise<void> {
    if (this.phase === 'idle' || this.phase === 'ending') return;
    this.token++;
    this.phase = 'ending';
    const device = this.device;
    const link = this.link;
    this.device = undefined;
    this.link = undefined;
    this.welcome = undefined;
    this.lastProgress = undefined;
    this.ports.status(reason);
    device?.stop();
    link?.send(JSON.stringify({ type: 'finish' }));
    link?.close();
    if (reason === 'lost' || reason === 'error') await device?.play('lost').catch(() => {});
    try {
      await device?.close();
    } catch {
      reason = 'error';
    }
    this.phase = 'idle';
    this.ports.status(reason);
  }
}

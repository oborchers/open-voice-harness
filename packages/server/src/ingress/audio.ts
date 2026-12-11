import { parseAudioControl } from '@ovh/core';
import type { Store } from '@ovh/core';
import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import type {
  AudioControl,
  AudioRelay,
  AudioWelcome,
  ClientLease,
  ClientLink,
  LiveAdapter,
  LiveConnect,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  Session,
  SessionId,
} from '@ovh/core/contracts';

export interface RelayOptions {
  store: Store;
  sessionId: SessionId;
  live: LiveAdapter;
  lease: ClientLease;
  profile: RuntimeConfig['profile'];
  input: () => LiveConnect;
  scheduler: Scheduler;
}
export class VoiceRelay implements AudioRelay {
  private session: Session;
  private started = false;
  private cancelLimit: (() => void) | undefined;
  private readonly unsubscribe: () => void;
  constructor(private readonly options: RelayOptions) {
    this.session = options.store.snapshot(options.sessionId).session;
    this.unsubscribe = options.live.subscribe((event) => this.event(event));
  }
  attach(link: ClientLink): void {
    this.options.live.close();
    this.cancelLimit?.();
    this.options.lease.attach(link);
    this.started = false;
    this.session = this.options.store.connect(this.options.sessionId, 'client');
    this.session = this.options.store.connect(this.options.sessionId, 'playback');
  }
  detach(link: ClientLink): void {
    if (!this.options.lease.detach(link)) return;
    this.cancelLimit?.();
    this.cancelLimit = undefined;
    // Part A has no grace period. A detached client must not keep billing Live.
    this.options.live.close();
    this.started = false;
  }
  private send(data: string | Uint8Array): void {
    const link = this.options.lease.current;
    if (link && !link.send(data)) {
      this.detach(link);
      link.close();
    }
  }
  receive(link: ClientLink, data: string | Uint8Array): void {
    if (link !== this.options.lease.current) return;
    try {
      if (typeof data === 'string') this.control(parseAudioControl(JSON.parse(data)), link);
      else if (this.started) {
        const frame = decodeAudio(data);
        const { clientGen, providerGen, playbackEpoch } = frame.header;
        if (this.options.store.accepts(this.session.id, { clientGen, providerGen, playbackEpoch }))
          this.options.live.sendAudio(frame);
      } else throw new Error('Audio before hello');
    } catch {
      this.send(
        JSON.stringify({
          type: 'error',
          providerGen: this.session.providerGen,
          code: 'invalid_audio_control',
          message: 'invalid_audio_control',
        }),
      );
      this.detach(link);
      link.close();
    }
  }
  private control(control: AudioControl, link: ClientLink): void {
    if (control.type === 'hello') {
      this.hello();
      return;
    }
    if (control.type === 'finish') {
      this.detach(link);
      link.close();
      return;
    }
    if (!this.started) throw new Error('Control before hello');
    const generations = control.type === 'receipt' ? control.progress : control;
    if (
      !this.options.store.accepts(this.session.id, {
        clientGen: generations.clientGen,
        providerGen: generations.providerGen,
      })
    )
      return;
    if (control.type === 'clear') {
      if (control.playbackEpoch <= this.session.playbackEpoch) return;
      if (control.playbackEpoch !== this.session.playbackEpoch + 1)
        throw new Error('Invalid epoch');
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.options.store.recordEvent(this.session.id, 'playback.clear', control);
    } else if (generations.playbackEpoch === this.session.playbackEpoch) {
      this.options.store.recordEvent(this.session.id, `playback.${control.type}`, control);
      if (control.type === 'receipt') this.options.live.reportPlayed(control.progress);
    }
  }
  private hello(): void {
    if (this.started) return;
    this.started = true;
    this.session = this.options.store.connect(this.session.id, 'provider');
    const { profile } = this.options;
    const welcome: AudioWelcome = {
      type: 'welcome',
      clientGen: this.session.clientGen,
      providerGen: this.session.providerGen,
      playbackEpoch: this.session.playbackEpoch,
      detector: profile.detector ?? { implementation: 'silero' },
      player: profile.player ?? {},
      earcons: profile.earcons ?? true,
      strings: profile.strings,
      earconAssets: profile.earcon_assets ?? {},
    };
    this.send(JSON.stringify(welcome));
    if (!this.options.lease.current) return;
    this.cancelLimit = this.options.scheduler.after(
      (profile.max_session_seconds ?? 300) * 1000,
      () => {
        const current = this.options.lease.current;
        if (current) {
          this.detach(current);
          current.close();
        }
      },
    );
    try {
      this.options.live.connect({ ...this.options.input(), providerGen: this.session.providerGen });
    } catch {
      this.event({
        type: 'error',
        providerGen: this.session.providerGen,
        code: 'provider_unavailable',
        message: 'provider_unavailable',
      });
    }
  }
  private event(event: LiveEvent): void {
    if (event.providerGen !== this.session.providerGen) return;
    if (event.type === 'audio') {
      if (!this.options.lease.current) return;
      const raw = atob(event.audio);
      const samples = Int16Array.from({ length: raw.length / 2 }, (_, i) => {
        const n = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
        return n > 32767 ? n - 65536 : n;
      });
      this.options.store.recordEvent(this.session.id, 'playback.received', {
        segment: event.segment,
        position: event.position,
        samples: samples.length,
        playbackEpoch: this.session.playbackEpoch,
      });
      this.send(
        encodeAudio({
          header: {
            version: 1,
            clientGen: this.session.clientGen,
            providerGen: this.session.providerGen,
            playbackEpoch: this.session.playbackEpoch,
            segment: event.segment,
            position: event.position,
            sampleRate: 24000,
            samples: samples.length,
          },
          samples,
        }),
      );
    } else {
      this.options.store.recordEvent(this.session.id, `live.${event.type}`, event);
      this.send(JSON.stringify(event));
      if (event.type === 'error') {
        const link = this.options.lease.current;
        if (link) {
          this.detach(link);
          link.close();
        }
      }
    }
  }
  close(): void {
    const current = this.options.lease.current;
    if (current) {
      this.detach(current);
      current.close();
    }
    this.cancelLimit?.();
    this.unsubscribe();
  }
}

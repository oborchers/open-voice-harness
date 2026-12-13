import { decodeAudio, encodeAudio, redactDiagnostic } from '@ovh/core/contracts';
import type {
  AudioControl,
  AudioPacket,
  AudioWelcome,
  AudioSignal,
  CallStartMark,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';
import type { SpeechEvent } from '../audio/detector';
import type { WorkletEvent } from '../audio/bridge';
import { Reconnect } from './reconnect';
import type { ClientPorts, DeviceEvents, StartupDetail, VoiceDevice } from './ports';

/** Conversation lifecycle. Browser sockets, audio and model loading are injected. */
export class VoiceClient {
  private device: VoiceDevice | undefined;
  private link: Reconnect | undefined;
  private resumeToken: string | undefined;
  private reconnecting = false;
  private stopDiagnostics = () => {};
  private diagnosticCount = 0;
  private socketReady = false;
  private welcome: AudioWelcome | undefined;
  private token = 0;
  private prepared = false;
  private providerReady = false;
  private everReady = false;
  private configuration = 0;
  private readonly pendingAudio: AudioPacket[] = [];
  private rtcReady = false;
  private localCapture = false;
  private latencyFault = false;
  private replayGap = false;
  private stopReason: 'manual' | 'device' | undefined;
  private lastSpeech: SpeechEvent | undefined;
  private lastDeviceState = '';
  private lastProgress: PlaybackProgress | undefined;
  private clickedAt: number | undefined;
  private readonly startupMarks: CallStartMark[] = [];
  private readonly startupPhases = new Set<CallStartMark['phase']>();
  phase: 'idle' | 'starting' | 'active' | 'reconnecting' | 'standby' | 'waking' | 'ending' = 'idle';
  constructor(private readonly ports: ClientPorts) {}
  async start(): Promise<void> {
    if (this.phase !== 'idle') return;
    const token = ++this.token;
    this.clickedAt = this.ports.startupClock?.();
    this.startupPhases.clear();
    this.startupMarks.length = 0;
    this.markStartup('click');
    this.phase = 'starting';
    this.prepared = false;
    this.lastDeviceState = '';
    this.everReady = false;
    this.latencyFault = false;
    this.replayGap = false;
    this.providerReady = false;
    this.ports.status('starting');
    this.stopDiagnostics =
      this.ports.diagnosticEvents?.((kind, message, id) => this.diagnostic(kind, message, id)) ??
      (() => {});
    try {
      // Called synchronously in the tap handler, before the first await.
      const device = this.createDevice(token);
      this.device = device;
      await device.prepare();
      if (token !== this.token) {
        await device.close();
        return;
      }
      this.markStartup('conversation_selected');
      this.link = new Reconnect({
        connect: (events) => this.ports.connect(events),
        scheduler: this.ports.scheduler,
        open: () => {
          if (this.device?.position) {
            void this.device
              .position()
              .then((progress) => {
                if (progress) this.lastProgress = progress;
                this.opened(token);
              })
              .catch(() => this.finish('error'));
          } else this.opened(token);
        },
        data: (value) => {
          if (token === this.token)
            void this.receive(value, token).catch(() => this.finish('error'));
        },
        lost: () => {
          if (token !== this.token) return;
          this.socketReady = false;
          this.ports.output?.(false);
          this.device?.disconnect?.();
          this.providerReady = false;
          this.phase = 'reconnecting';
          this.ports.status('reconnecting');
          if (this.everReady && !this.reconnecting) void this.device?.play('lost').catch(() => {});
          this.reconnecting = true;
        },
      });
      this.link.start();
    } catch (error) {
      if (token === this.token) await this.finish(this.ports.startFailure?.(error) ?? 'error');
    }
  }
  private createDevice(token: number): VoiceDevice {
    const device = this.ports.device({
      control: (control) => {
        if (token !== this.token || !this.welcome) return;
        if (control.type === 'media_output') this.ports.output?.(control.playing);
        if (control.type === 'clear') this.welcome.playbackEpoch = control.playbackEpoch;
        this.send(control);
      },
      audio: (event) => {
        if (token === this.token) this.audio(event);
      },
      speech: (event) => {
        if (token !== this.token || !this.welcome) return;
        this.lastSpeech = event;
        if (event.speaking && this.phase === 'standby') {
          this.send({ type: 'power', state: 'wake', ...this.generations() });
          this.power('waking');
        }
        this.send({
          type: 'activity',
          ...this.generations(),
          speaking: event.speaking,
          probability: event.probability,
          time: event.time,
        });
      },
      state: (state) => {
        if (token !== this.token) return;
        this.observeDevice(state);
        if (this.welcome) {
          this.send({ type: 'diagnostic', ...this.generations(), ...state });
          if (state.audioState && state.audioState !== 'running') {
            this.ports.output?.(false);
            this.stopReason = 'device';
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
      health: () => {
        if (token === this.token) this.ports.health?.();
      },
      startup: (phase, detail) => {
        if (token === this.token) this.markStartup(phase, detail);
      },
      error: () => {
        if (token === this.token) void this.finish('error');
      },
    });
    return device;
  }
  private observeDevice(state: Parameters<DeviceEvents['state']>[0]): void {
    if (!state.audioState && !state.microphoneState) return;
    const value = [state.audioState, state.microphoneState, state.microphoneReason]
      .filter(Boolean)
      .join(' / ');
    if (this.lastDeviceState !== value) {
      this.lastDeviceState = value;
      this.ports.record?.('audio context / microphone', value);
    }
    this.ports.health?.();
  }
  audioInterrupted(): boolean {
    return this.device?.audioInterrupted?.() ?? false;
  }
  resumeAudio(): Promise<void> | undefined {
    return this.device?.resumeAudio?.();
  }
  private opened(token: number): void {
    if (token !== this.token) return;
    this.socketReady = true;
    this.markStartup('socket_open');
    this.diagnosticCount = 0;
    const played = this.lastProgress;
    this.send({
      type: 'hello',
      version: 1,
      capabilities: this.device?.offer && this.device.answer ? ['rtc'] : [],
      ...(this.resumeToken ? { resumeToken: this.resumeToken } : {}),
      ...(!this.reconnecting ? { newStart: true } : {}),
      ...(played?.samplePosition !== undefined
        ? { lastPlayed: { segment: played.segment, samplePosition: played.samplePosition } }
        : {}),
    });
  }
  private generations() {
    const w = this.welcome!;
    return { clientGen: w.clientGen, providerGen: w.providerGen, playbackEpoch: w.playbackEpoch };
  }
  private send(control: AudioControl): void {
    if (this.socketReady) this.link?.send(JSON.stringify(control));
  }
  private markStartup(phase: CallStartMark['phase'], detail?: StartupDetail): void {
    const atMs = this.ports.startupClock?.();
    if (atMs === undefined || this.clickedAt === undefined || this.startupPhases.has(phase)) return;
    this.startupPhases.add(phase);
    this.startupMarks.push({ phase, atMs, sinceClickMs: atMs - this.clickedAt, ...detail });
    if (this.welcome) this.flushStartup();
  }
  private flushStartup(): void {
    for (const mark of this.startupMarks.splice(0))
      if (this.welcome?.startupTracing)
        this.send({ type: 'call_start', ...this.generations(), mark });
  }
  private diagnostic(kind: 'error' | 'unhandledrejection', message: string, id: string) {
    if (!this.socketReady || !this.welcome || this.diagnosticCount >= 20) return;
    this.diagnosticCount++;
    const text = redactDiagnostic(message);
    let part = 0;
    for (let offset = 0; offset < text.length; offset += 4096)
      this.send({
        type: 'browser_error',
        ...this.generations(),
        kind,
        id,
        message: text.slice(offset, offset + 4096),
        part: part++,
      });
  }
  private async receive(value: string | Uint8Array, token: number): Promise<void> {
    if (typeof value !== 'string') {
      if (!this.welcome) return;
      const packet = decodeAudio(value);
      if (this.prepared) this.device?.receive(packet);
      else this.pendingAudio.push(packet);
      return;
    }
    const event = JSON.parse(value) as AudioWelcome | LiveEvent | AudioSignal;
    if (event.type === 'welcome') {
      this.welcome = event;
      this.markStartup('welcome');
      this.flushStartup();
      this.ports.record?.('transport', event.transport ?? 'websocket');
      this.resumeToken = event.resumeToken;
      this.rtcReady = false;
      await this.configure(event, token);
    } else if (event.type === 'connection') {
      await this.connection(event, token);
    } else if (event.type === 'ready') {
      if (this.welcome && event.providerGen !== this.welcome.providerGen) return;
      this.providerReady = true;
      this.markStartup('provider_ready');
      this.ready();
    } else await this.liveEvent(event, token);
  }
  private async liveEvent(event: LiveEvent, token: number): Promise<void> {
    if (event.providerGen !== this.welcome?.providerGen) return;
    this.observeLiveActivity(event);
    if (event.type === 'transportRenewed') this.transportReady(event.phase === 'completed');
    else if (event.type === 'rtc.offer_requested') await this.offer(token);
    else if (event.type === 'rtc.close_requested') {
      this.rtcReady = false;
      this.device?.disconnect?.();
    } else if (event.type === 'paused') this.power('standby');
    else if (event.type === 'resumed') this.power('active');
    else if (event.type === 'error') await this.finish('lost');
  }
  private transportReady(ready: boolean): void {
    this.providerReady = ready;
    if (this.phase === 'active') this.ports.status(ready ? 'active' : 'reconnecting');
    else if (ready) this.ready();
  }
  private observeLiveActivity(event: LiveEvent): void {
    if (event.type === 'transcript' && event.role === 'user')
      this.ports.record?.('received words', event.text);
    if (confirmsUser(event)) this.device?.confirmUser?.();
  }
  private async offer(token: number): Promise<void> {
    const generation = this.welcome?.providerGen;
    const sdp = await this.device?.offer?.();
    if (sdp && token === this.token && generation === this.welcome?.providerGen) {
      this.markStartup('offer_sent');
      this.send({ type: 'webrtc_offer', ...this.generations(), sdp });
    }
  }
  private async connection(event: AudioSignal, token: number): Promise<void> {
    if (terminalBeforeWelcome(event.reason, this.welcome))
      return this.finish(event.reason, event.message);
    if (event.reason === 'webrtc_answer') return this.answer(event, token);
    if (
      !['provider_generation', 'reconnecting'].includes(event.reason) &&
      event.providerGen !== this.welcome?.providerGen
    )
      return;
    if (event.reason === 'power') {
      this.power(event.power ?? 'active');
    } else if (event.reason === 'provider_generation' && this.welcome) {
      await this.generation(event, token);
    } else if (this.connectionNotice(event.reason)) {
      return;
    } else if (event.reason === 'reconnecting') {
      this.recover();
    } else {
      const device = this.device;
      const line = this.limitLine(event.reason);
      await this.finish(event.reason);
      if (line) await device?.say?.(line);
    }
  }

  private connectionNotice(reason: string): boolean {
    if (reason === 'playback_replay_gap') this.replayGap = true;
    else if (reason !== 'restoring_conversation') return false;
    this.ports.status(reason);
    return true;
  }

  private recover(): void {
    this.providerReady = false;
    this.reconnecting = true;
    if (this.phase !== 'waking') this.phase = 'reconnecting';
    this.ports.status('reconnecting');
  }
  private failureTone(reason: string): boolean {
    return (
      this.everReady &&
      !['ended', 'taken_over', 'limit', 'cost_limit', 'provider_limit', 'wake_limit'].includes(
        reason,
      )
    );
  }
  private async generation(event: AudioSignal, token: number): Promise<void> {
    if (event.providerGen !== this.welcome!.providerGen) {
      this.rtcReady = false;
      this.providerReady = false;
      this.startupPhases.clear();
    }
    this.welcome!.providerGen = event.providerGen;
    this.welcome!.playbackEpoch = event.playbackEpoch ?? this.welcome!.playbackEpoch;
    this.restoreActivity();
    await this.configure(this.welcome!, token);
  }
  private async configure(welcome: AudioWelcome, token: number): Promise<void> {
    const configuration = ++this.configuration;
    this.prepared = false;
    this.pendingAudio.length = 0;
    await this.device!.configure({ ...welcome });
    if (token !== this.token || configuration !== this.configuration) return;
    this.prepared = true;
    this.markStartup('device_configured');
    for (const packet of this.pendingAudio) this.device?.receive(packet);
    this.pendingAudio.length = 0;
    this.ready();
  }
  private async answer(event: AudioSignal, token: number): Promise<void> {
    if (event.providerGen !== this.welcome?.providerGen || !event.sdp) return;
    this.markStartup('answer_received');
    await this.device?.answer?.(event.sdp);
    if (token !== this.token || event.providerGen !== this.welcome?.providerGen) return;
    this.rtcReady = true;
    this.ready();
  }
  private limitLine(reason: string): string | undefined {
    const keys: { [key: string]: string } = {
      limit: 'session_limit',
      cost_limit: 'cost_limit',
      provider_limit: 'provider_limit',
      wake_limit: 'wake_limit',
    };
    const key = keys[reason];
    return key ? this.welcome?.strings[key] : undefined;
  }
  private restoreActivity(): void {
    const event = this.lastSpeech;
    if (event)
      this.send({
        type: 'activity',
        ...this.generations(),
        speaking: event.speaking,
        probability: event.probability,
        time: event.time,
      });
  }
  private power(state: string): void {
    if (state === 'message_wake_unsupported') {
      this.ports.status(state);
      return;
    }
    if (state === 'closed' || state === 'standby') this.idlePower(state);
    else this.activePower(state);
    this.ports.status(state);
  }
  private idlePower(state: string): void {
    this.ports.output?.(false);
    if (state === 'closed') {
      this.rtcReady = false;
      this.device?.disconnect?.();
    }
    if (this.phase === 'standby' && this.localCapture === (state === 'closed')) return;
    this.localCapture = state === 'closed';
    this.phase = 'standby';
    this.providerReady = false;
    this.device?.power?.(state);
    void this.device?.play('standby').catch(() => this.finish('error'));
  }
  private activePower(state: string): void {
    if (state === 'waking') {
      if (this.phase === 'waking') return;
      this.phase = 'waking';
      this.device?.power?.('active');
      void this.device?.play('wake').catch(() => this.finish('error'));
    } else if (state === 'active') {
      if (this.welcome?.transport === 'webrtc' && !this.rtcReady) return;
      if (this.phase === 'standby')
        void this.device?.play('wake').catch(() => this.finish('error'));
      this.phase = 'active';
      this.providerReady = true;
      this.device?.power?.('active');
    }
  }
  private ready(): void {
    const rtc = this.welcome?.transport === 'webrtc';
    if (
      !this.prepared ||
      !this.providerReady ||
      (rtc && !this.rtcReady) ||
      !['starting', 'reconnecting', ...(rtc ? ['waking'] : [])].includes(this.phase)
    )
      return;
    this.phase = 'active';
    this.everReady = true;
    this.localCapture = false;
    this.device?.power?.('active');
    this.link?.connected();
    this.ports.status(
      this.replayGap ? 'playback_replay_gap' : (this.welcome?.strings['ready'] ?? 'ready'),
    );
    const tone = this.reconnecting ? 'restored' : 'ready';
    this.reconnecting = false;
    this.playReady(tone);
  }
  private playReady(tone: 'ready' | 'restored'): void {
    const token = this.token;
    let started = false;
    void this.device!.play(tone, () => {
      started = true;
      if (tone === 'ready' && token === this.token) this.markStartup('ready_tone_started');
    })
      .then(() => {
        if (!started && tone === 'ready' && token === this.token)
          this.markStartup('ready_tone_skipped');
      })
      .catch(() => this.finish('error'));
  }
  private audio(event: WorkletEvent): void {
    if (!this.welcome) return;
    if (event.type === 'mic') {
      if (this.welcome.transport === 'webrtc') return;
      if (
        !['active', 'waking'].includes(this.phase) &&
        !(this.phase === 'standby' && !this.localCapture)
      )
        return;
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
      this.link?.send(frame);
    } else if (event.type === 'wake') {
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: (event.frame / event.rate) * 1000,
        ...(event.prefixSamples !== undefined ? { wakePrefixSamples: event.prefixSamples } : {}),
        ...(event.toRenderMs !== undefined ? { wakeToRenderMs: event.toRenderMs } : {}),
      });
    } else if (event.type === 'stop') {
      this.ports.output?.(false);
      this.welcome.playbackEpoch = event.stop.epoch;
      const progress = event.stop.progress;
      this.lastProgress = progress;
      this.send({
        type: 'clear',
        ...this.generations(),
        rendered: progress.rendered,
        discarded: progress.discarded,
        reason: this.stopReason ?? 'speech',
      });
      this.stopReason = undefined;
      this.send({ type: 'receipt', progress });
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: (event.stop.flushFrame / event.stop.sampleRate) * 1000,
        sampleRate: event.stop.sampleRate,
        requestedFrame: event.stop.requestedFrame,
        flushFrame: event.stop.flushFrame,
      });
    } else if (event.type === 'progress') this.playbackProgress(event, this.welcome);
  }
  private playbackProgress(
    event: Extract<WorkletEvent, { type: 'progress' }>,
    welcome: AudioWelcome,
  ): void {
    this.ports.output?.(event.playing);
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
      renderDelayMs: event.renderDelayMs,
    });
    this.send({
      type: 'media_output',
      ...this.generations(),
      time: (event.frame / event.rate) * 1000,
      playing: event.playing,
    });
    this.latency(event, welcome.player.backlogMs ?? 500);
  }
  private latency(event: Extract<WorkletEvent, { type: 'progress' }>, backlogMs: number): void {
    const fault = event.renderDelayMs > backlogMs;
    if (!this.replayGap && (fault || this.latencyFault))
      this.ports.status(fault ? 'playback_latency_fault' : this.phase);
    this.latencyFault = fault;
  }
  mute(muted: boolean): void {
    this.device?.mute?.(muted);
  }
  stopPlayback(): void {
    this.stopReason = 'manual';
    this.device?.stop();
  }
  private async endTone(device: typeof this.device, reason: string): Promise<void> {
    if (reason === 'silence_timeout') await device?.play('standby').catch(() => {});
    else if (this.failureTone(reason)) await device?.play('lost').catch(() => {});
    else if (reason === 'ended') await device?.play('ended').catch(() => {});
  }
  async finish(reason = 'ended', message?: string): Promise<void> {
    if (this.phase === 'idle' || this.phase === 'ending') return;
    this.token++;
    this.phase = 'ending';
    this.stopDiagnostics();
    this.stopDiagnostics = () => {};
    const device = this.device;
    const link = this.link;
    const cancelReconnect = reason === 'ended' && this.reconnecting;
    const captureStoppedAt = device?.stopCapture?.();
    if (this.welcome && captureStoppedAt !== undefined)
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: captureStoppedAt,
        microphoneState: 'off',
        microphoneReason: reason,
      });
    this.socketReady = false;
    this.resumeToken = undefined;
    this.reconnecting = false;
    this.device = undefined;
    this.link = undefined;
    this.welcome = undefined;
    this.lastProgress = undefined;
    this.pendingAudio.length = 0;
    this.lastSpeech = undefined;
    this.stopReason = undefined;
    this.ports.status(reason);
    device?.stop();
    link?.send(JSON.stringify({ type: 'finish' }));
    link?.close();
    if (!cancelReconnect) await this.endTone(device, reason);
    try {
      await device?.close();
    } catch {
      reason = 'error';
    }
    this.phase = 'idle';
    this.ports.status(reason, message);
  }
}

function confirmsUser(event: LiveEvent): boolean {
  return (
    event.type === 'userActivity' ||
    (event.type === 'transcript' && event.role === 'user' && !!event.text.trim())
  );
}

function terminalBeforeWelcome(reason: string, welcome: AudioWelcome | undefined): boolean {
  return (
    [
      'client_outdated',
      'provider_unavailable',
      'instructions_too_long',
      'invalid_audio_control',
      'taken_over',
      'provider_ended',
    ].includes(reason) ||
    (!welcome && ['cost_limit', 'limit', 'provider_limit', 'wake_limit'].includes(reason))
  );
}

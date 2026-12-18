import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import type {
  AudioContext,
  AudioControl,
  AudioPacket,
  AudioWelcome,
  AudioSignal,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';
import type { SpeechEvent } from '../audio/detector';
import type { WorkletEvent } from '../audio/bridge';
import { browserErrorControls, endPlan } from './call-controls';
import { callHello, callWarning, endTone, Reconnect, terminalBeforeWelcome } from './reconnect';
import { CallStartup } from './call-startup';
import { FirstExchange } from './first-exchange';
import { limitLine } from '../state/call';
import type { ClientPorts, DeviceEvents, VoiceDevice } from './ports';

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
  private soundOff = false;
  /** The server may hold the sound off: the last report said so, was lost, or the call is a resumed one. */
  private serverSoundOff = false;
  private replayGap = false;
  private stopReason: 'manual' | 'device' | undefined;
  private lastSpeech: SpeechEvent | undefined;
  private lastDeviceState = '';
  private lastProgress: PlaybackProgress | undefined;
  private readonly startup: CallStartup;
  private exchange: FirstExchange | undefined;
  phase: 'idle' | 'starting' | 'active' | 'reconnecting' | 'standby' | 'waking' | 'ending' = 'idle';
  constructor(private readonly ports: ClientPorts) {
    this.startup = new CallStartup(ports.startupClock, (mark) =>
      this.send({ type: 'call_start', ...this.generations(), mark }),
    );
  }
  async start(exchanged?: () => void, resumeToken?: string): Promise<void> {
    if (this.phase !== 'idle') return;
    if (resumeToken) [this.resumeToken, this.reconnecting] = [resumeToken, true];
    const token = ++this.token;
    this.exchange = exchanged && new FirstExchange(exchanged);
    this.startup.start();
    this.phase = 'starting';
    this.prepared = false;
    this.lastDeviceState = '';
    this.everReady = false;
    this.latencyFault = false;
    this.replayGap = false;
    this.soundOff = false;
    this.serverSoundOff = resumeToken !== undefined;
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
      this.startup.mark('conversation_selected');
      this.link = new Reconnect({
        connect: (events) => this.ports.connect(events),
        scheduler: this.ports.scheduler,
        open: (current) => {
          if (this.device?.position) {
            void this.device
              .position()
              .then((progress) => {
                if (!current()) return;
                if (progress) this.lastProgress = progress;
                this.opened(token);
              })
              .catch(() => {
                if (current()) return this.finish('error');
              });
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
      mediaReady: () => {
        if (token === this.token) this.ready();
      },
      startup: (phase, detail) => {
        if (token === this.token) this.startup.mark(phase, detail);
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
  audioDiagnostics(): string | undefined {
    return this.device?.audioDiagnostics?.();
  }
  resumeAudio(): Promise<void> | undefined {
    return this.device?.resumeAudio?.();
  }
  private opened(token: number): void {
    if (token !== this.token) return;
    this.startup.socketOpened();
    this.diagnosticCount = 0;
    this.link?.hello(
      callHello(
        !!(this.device?.offer && this.device.answer),
        this.reconnecting,
        this.resumeToken,
        this.lastProgress,
      ),
    );
  }
  private generations() {
    const w = this.welcome!;
    return { clientGen: w.clientGen, providerGen: w.providerGen, playbackEpoch: w.playbackEpoch };
  }
  private send(control: AudioControl): boolean {
    return this.socketReady && (this.link?.send(JSON.stringify(control)) ?? false);
  }
  private diagnostic(kind: 'error' | 'unhandledrejection', message: string, id: string) {
    if (!this.socketReady || !this.welcome || this.diagnosticCount >= 20) return;
    this.diagnosticCount++;
    for (const control of browserErrorControls(kind, message, id, this.generations()))
      this.send(control);
  }
  private async receive(value: string | Uint8Array, token: number): Promise<void> {
    if (typeof value !== 'string') {
      if (!this.welcome) return;
      const packet = decodeAudio(value);
      if (this.prepared) this.device?.receive(packet);
      else this.pendingAudio.push(packet);
      return;
    }
    const event = JSON.parse(value) as AudioWelcome | LiveEvent | AudioSignal | AudioContext;
    if (event.type === 'welcome') return this.acceptWelcome(event, token);
    if (event.type === 'connection') return this.connection(event, token);
    if (event.type !== 'ready') return this.liveEvent(event, token);
    if (this.welcome && event.providerGen !== this.welcome.providerGen) return;
    this.providerReady = true;
    this.device?.rtcProviderReady?.(true);
    this.startup.mark('provider_ready');
    this.ready();
  }
  private acceptWelcome(event: AudioWelcome, token: number): Promise<void> {
    this.socketReady = true;
    if (!event.resumed || event.providerGen !== this.welcome?.providerGen) {
      this.ports.context?.(undefined);
      this.exchange?.reset();
    }
    this.welcome = event;
    this.startup.welcome(event.startupTracing === true);
    this.ports.record?.('transport', event.transport ?? 'websocket');
    this.resumeToken = event.resumeToken;
    this.ports.resume?.write(event.resumeToken);
    this.rtcReady = false;
    return this.configure(event, token);
  }
  private async liveEvent(event: LiveEvent | AudioContext, token: number): Promise<void> {
    if (event.providerGen !== this.welcome?.providerGen) return;
    this.observeLiveActivity(event);
    if (event.type === 'transportRenewed') this.transportReady(event.phase === 'completed');
    else if (event.type === 'rtc.offer_requested') await this.offer(token);
    else if (event.type === 'rtc.disconnected') {
      this.providerReady = false;
      this.device?.rtcProviderReady?.(false);
    } else if (event.type === 'rtc.close_requested') {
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
  private observeLiveActivity(event: LiveEvent | AudioContext): void {
    if (event.type === 'context') return this.ports.context?.(event);
    if (event.type === 'transcript' && this.everReady) this.exchange?.observe(event);
    if (event.type === 'transcript' && event.role === 'user')
      this.ports.record?.('received words', event.text);
    if (event.type === 'transcript' && event.role === 'user' && event.text.trim())
      this.device?.confirmUser?.();
  }
  private async offer(token: number): Promise<void> {
    const generation = this.welcome?.providerGen;
    const sdp = await this.device?.offer?.();
    if (sdp && token === this.token && generation === this.welcome?.providerGen) {
      this.startup.mark('offer_sent');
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
    } else if (this.connectionNotice(event)) {
      return;
    } else if (event.reason === 'reconnecting') {
      this.recover();
    } else {
      const device = this.device;
      const line = limitLine(event.reason, this.welcome);
      await this.finish(event.reason);
      if (line) await device?.say?.(line);
    }
  }

  private connectionNotice(event: AudioSignal): boolean {
    if (callWarning(event, this.device, this.ports)) return true;
    const { reason } = event;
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
  private async generation(event: AudioSignal, token: number): Promise<void> {
    if (event.providerGen !== this.welcome!.providerGen) {
      this.rtcReady = false;
      this.providerReady = false;
      this.startup.newProvider();
      this.ports.context?.(undefined);
      this.exchange?.reset();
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
    this.device?.setSound?.(this.soundOff);
    this.restoreSound();
    this.startup.mark('device_configured');
    for (const packet of this.pendingAudio) this.device?.receive(packet);
    this.pendingAudio.length = 0;
    this.ready();
  }
  private async answer(event: AudioSignal, token: number): Promise<void> {
    if (event.providerGen !== this.welcome?.providerGen || !event.sdp) return;
    this.startup.mark('answer_received');
    await this.device?.answer?.(event.sdp);
    if (token !== this.token || event.providerGen !== this.welcome?.providerGen) return;
    this.rtcReady = true;
    this.ready();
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
      if (this.welcome?.transport === 'webrtc' && !this.rtcEstablished()) return;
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
      (rtc && !this.rtcEstablished()) ||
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
    const token = this.token;
    void this.startup
      .playReady(this.device!, tone, () => token === this.token)
      .catch(() => this.finish('error'));
  }
  private rtcEstablished(): boolean {
    return this.rtcReady && (this.device?.rtcConnected?.() ?? true);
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
    } else if (event.type === 'stop') this.playbackStopped(event.stop, this.welcome);
    else if (event.type === 'progress') this.playbackProgress(event, this.welcome);
  }
  private playbackStopped(
    stop: Extract<WorkletEvent, { type: 'stop' }>['stop'],
    welcome: AudioWelcome,
  ): void {
    this.ports.output?.(false);
    welcome.playbackEpoch = stop.epoch;
    const progress = stop.progress;
    this.lastProgress = progress;
    this.send({
      type: 'clear',
      ...this.generations(),
      rendered: progress.rendered,
      discarded: progress.discarded,
      reason: this.stopReason ?? 'speech',
      ...(stop.speechEvidence ? { speechEvidence: stop.speechEvidence } : {}),
    });
    this.stopReason = undefined;
    this.send({ type: 'receipt', progress });
    this.send({
      type: 'diagnostic',
      ...this.generations(),
      time: (stop.flushFrame / stop.sampleRate) * 1000,
      sampleRate: stop.sampleRate,
      requestedFrame: stop.requestedFrame,
      flushFrame: stop.flushFrame,
    });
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
  /** The sound key. The server learns it, because it decides what counts as heard or read. */
  setSound(off: boolean): void {
    this.soundOff = off;
    this.device?.setSound?.(off);
    this.restoreSound();
  }
  /**
   * Send the sound state after every change and every configuration while it is off or the
   * server may still hold it off. A lost message, a reconnect, a new provider or a reloaded page
   * cannot leave the server with another state. A call that starts with sound on sends nothing.
   */
  private restoreSound(): void {
    if (!this.welcome || !(this.soundOff || this.serverSoundOff)) return;
    const sent = this.send({ type: 'sound', ...this.generations(), off: this.soundOff });
    this.serverSoundOff = !sent || this.soundOff;
  }
  /** The page is unloading. The server keeps the call for a short window so a reload can resume. */
  leave(): Promise<void> {
    const live = this.resumeToken && this.phase !== 'idle' && this.phase !== 'ending';
    if (live && this.welcome && this.socketReady) this.send({ type: 'leaving' });
    return this.finish(live ? 'leaving' : 'ended');
  }
  keepCall(): void {
    if (this.welcome) this.send({ type: 'keep_call', ...this.generations() });
  }
  stopPlayback(): void {
    this.stopReason = 'manual';
    this.device?.stop();
  }
  private stopCapture(device: typeof this.device, reason: string): void {
    const captureStoppedAt = device?.stopCapture?.();
    if (this.welcome && captureStoppedAt !== undefined)
      this.send({
        type: 'diagnostic',
        ...this.generations(),
        time: captureStoppedAt,
        microphoneState: 'off',
        microphoneReason: reason,
      });
  }
  async finish(reason = 'ended', message?: string): Promise<void> {
    if (this.phase === 'idle' || this.phase === 'ending') return;
    this.token++;
    this.exchange = undefined;
    this.phase = 'ending';
    this.stopDiagnostics();
    this.stopDiagnostics = () => {};
    const device = this.device;
    const link = this.link;
    const { leaving, finishLink, cancelReconnect } = endPlan(
      reason,
      this.socketReady,
      this.reconnecting,
    );
    const finalPosition = this.socketReady ? device?.finalPosition?.() : undefined;
    this.stopCapture(device, reason);
    if (!leaving) this.ports.resume?.write(undefined);
    this.socketReady = this.reconnecting = false;
    this.resumeToken = undefined;
    this.device = undefined;
    this.link = undefined;
    this.welcome = undefined;
    this.lastProgress = undefined;
    this.pendingAudio.length = 0;
    this.lastSpeech = undefined;
    this.stopReason = undefined;
    this.ports.status(reason);
    device?.stop();
    await link?.finish(finalPosition, finishLink);
    if (!cancelReconnect && !leaving) await endTone(device, reason, this.everReady);
    try {
      await device?.close();
    } catch {
      reason = 'error';
    }
    this.phase = 'idle';
    this.ports.status(reason, message);
  }
}

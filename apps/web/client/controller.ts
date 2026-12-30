import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { SpeechEvent } from '../audio/detector';
import { browserErrorControls, endPlan } from './call-controls';
import { callHello, Reconnect } from './reconnect';
import { captureOff, finishCallAudio } from './call-finish';
import { receive } from './controller-signaling';
import { power } from './controller-power';
import type { ClientContext } from './controller-context';
import { CallStartup } from './call-startup';
import { FirstExchange } from './first-exchange';
import { WorkingTone } from './working-tone';
import { DoneTone } from './done-tone';
import type { AudioPaths, ClientPorts, VoiceDevice } from './ports';

/** Conversation lifecycle. Browser sockets, audio and model loading are injected. */
export class VoiceClient implements ClientContext {
  device: VoiceDevice | undefined;
  link: Reconnect | undefined;
  resumeToken: string | undefined;
  reconnecting = false;
  private stopDiagnostics = () => {};
  private diagnosticCount = 0;
  socketReady = false;
  welcome: AudioWelcome | undefined;
  token = 0;
  prepared = false;
  providerReady = false;
  everReady = false;
  configuration = 0;
  rtcReady = false;
  localCapture = false;
  readonly working: WorkingTone;
  readonly done: DoneTone;
  /** The connection whose audio was last waited for. */
  private heard: { generation: string; running: Promise<void> } | undefined;
  lastSpeech: SpeechEvent | undefined;
  /** The call that just ended, which may still send its finish and play its last sound. */
  private ended: { device: VoiceDevice | undefined; link: Reconnect | undefined } | undefined;
  readonly startup: CallStartup;
  exchange: FirstExchange | undefined;
  phase: 'idle' | 'starting' | 'active' | 'reconnecting' | 'standby' | 'waking' = 'idle';
  constructor(readonly ports: ClientPorts) {
    this.working = new WorkingTone({
      scheduler: ports.scheduler,
      now: () => ports.startupClock?.() ?? Date.now(),
      ready: () => this.phase === 'active' && this.providerReady,
      play: () => this.device?.workingTone?.(),
      report: (wait) => this.device?.workingWaited?.(wait),
    });
    this.done = new DoneTone({
      scheduler: ports.scheduler,
      now: () => ports.startupClock?.() ?? Date.now(),
      ready: () => this.phase === 'active' && this.providerReady,
      play: () => {
        const sounding = this.device?.doneTone?.();
        if (sounding) this.working.cover(sounding);
      },
    });
    this.startup = new CallStartup(ports.startupClock, (mark) =>
      this.send({ type: 'call_start', ...this.generations(), mark }),
    );
  }
  async start(exchanged?: () => void, resumeToken?: string): Promise<void> {
    if (this.phase !== 'idle') return;
    this.endLastSound();
    if (resumeToken) [this.resumeToken, this.reconnecting] = [resumeToken, true];
    const token = ++this.token;
    this.exchange = exchanged && new FirstExchange(exchanged);
    this.startup.start();
    this.phase = 'starting';
    this.prepared = false;
    this.everReady = false;
    this.heard = undefined;
    this.working.reset();
    this.done.reset();
    this.providerReady = false;
    this.ports.status('starting');
    this.stopDiagnostics =
      this.ports.diagnosticEvents?.((kind, message, id) => this.diagnostic(kind, message, id)) ??
      (() => {});
    try {
      // Called synchronously in the tap handler, before the first await.
      const device = this.createDevice(token);
      this.device = device;
      device.setDialing?.(true);
      // A failing microphone ends the call at once, also while the server is already spoken to.
      const microphone = device.prepare().catch(async (error: unknown) => {
        if (token === this.token) await this.fail(error);
        throw error;
      });
      microphone.catch(() => {});
      await (device.select?.(microphone) ?? microphone);
      if (token !== this.token) {
        await device.close();
        return;
      }
      this.startup.mark('conversation_selected');
      this.link = new Reconnect(this.ports, {
        open: () => this.opened(token),
        data: (value) => {
          if (token !== this.token) return;
          // An ended call that fails late must not end the one that followed it.
          void receive(this, value, token).catch(() =>
            token === this.token ? this.finish('error') : undefined,
          );
        },
        lost: () => {
          if (token !== this.token) return;
          this.socketReady = false;
          this.working.reset();
          this.done.reset();
          this.output(false);
          this.device?.rtcProviderReady?.(false);
          this.providerReady = false;
          this.phase = 'reconnecting';
          this.ports.status('reconnecting');
          if (this.everReady && !this.reconnecting) void this.device?.play('lost').catch(() => {});
          this.reconnecting =
            this.everReady || !!this.resumeToken || this.link?.attemptedHello === true;
        },
      });
      this.link.start();
      await microphone;
    } catch (error) {
      if (token === this.token) await this.fail(error);
    }
  }
  private fail(error: unknown): Promise<void> {
    return this.finish(this.ports.startFailure?.(error) ?? 'error');
  }
  /** A phone has one audio session, so a new call ends the last sound of the one before. */
  private endLastSound(): void {
    const sounding = this.ended?.device;
    this.ended = undefined;
    if (!sounding?.tapForCapture) return;
    // The old microphone is released before the new one is asked for.
    sounding.stopCapture?.();
    void sounding.close().catch(() => {});
  }
  private createDevice(token: number): VoiceDevice {
    const device = this.ports.device({
      control: (control) => {
        if (token !== this.token || !this.welcome) return;
        if (control.type === 'webrtc_failed') return this.link?.restart();
        if (control.type === 'media_output') this.output(control.playing);
        if (control.type === 'clear') this.welcome.playbackEpoch = control.playbackEpoch;
        this.send(control);
      },
      speech: (event) => {
        if (token !== this.token || !this.welcome) return;
        this.lastSpeech = event;
        this.working.user(event.speaking);
        this.done.user(event.speaking);
        if (event.speaking && this.phase === 'standby') {
          this.send({ type: 'power', state: 'wake', ...this.generations() });
          power(this, 'waking');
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
        this.startup.observeDevice(state, this.ports);
        if (this.welcome) {
          this.send({ type: 'diagnostic', ...this.generations(), ...state });
          if (state.audioState && state.audioState !== 'running') {
            this.output(false);
            device.stop('device');
            this.ports.status(state.audioState);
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
  output(playing: boolean): void {
    this.working.model(playing);
    this.done.model(playing);
    this.ports.output?.(playing);
  }
  audioPaths(): AudioPaths | undefined {
    return this.device?.audioPaths?.();
  }
  restartAudio(newCapture: boolean): Promise<void> | undefined {
    return this.device?.restartAudio?.(newCapture);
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
      callHello(!!(this.device?.offer && this.device.answer), this.reconnecting, this.resumeToken),
    );
  }
  generations() {
    const w = this.welcome!;
    return { clientGen: w.clientGen, providerGen: w.providerGen, playbackEpoch: w.playbackEpoch };
  }
  send(control: AudioControl): void {
    if (this.socketReady) this.link?.send(JSON.stringify(control));
  }
  private diagnostic(kind: 'error' | 'unhandledrejection', message: string, id: string) {
    if (!this.socketReady || !this.welcome || this.diagnosticCount >= 20) return;
    this.diagnosticCount++;
    for (const control of browserErrorControls(kind, message, id, this.generations()))
      this.send(control);
  }

  ready(): void {
    if (!this.prepared || !this.providerReady || !this.rtcEstablished()) return;
    const running = this.audioRunning();
    if (!['starting', 'reconnecting', 'waking'].includes(this.phase)) return;
    this.setDialing(false);
    this.phase = 'active';
    this.everReady = true;
    this.localCapture = false;
    this.device?.power?.('active');
    this.link?.connected();
    this.ports.status(this.welcome?.strings['ready'] ?? 'ready');
    const tone = this.reconnecting ? 'restored' : 'ready';
    this.reconnecting = false;
    const token = this.token;
    // A newer connection waits for its own audio, so this one then stays silent.
    const current = () =>
      token === this.token &&
      this.phase === 'active' &&
      this.providerReady &&
      this.heard?.running === running;
    // The connection sound promises that the call runs, so it waits for both ways of the audio.
    void running
      .then(() => (current() ? this.startup.playReady(this.device!, tone, current) : undefined))
      .catch(() => this.finish('error'));
  }
  /** Tells the server once per connection that the caller can hear and be heard. */
  private audioRunning(): Promise<void> {
    const { clientGen, providerGen } = this.welcome!;
    const generation = `${clientGen}/${providerGen}`;
    if (this.heard?.generation === generation) return this.heard.running;
    const running = Promise.resolve(this.ports.audioRunning?.()).then(() => {
      // A newer welcome may already be here, whose audio nothing has judged yet.
      if (this.welcome?.clientGen === clientGen && this.welcome.providerGen === providerGen)
        this.send({ type: 'audio_running', ...this.generations() });
    });
    this.heard = { generation, running };
    return running;
  }
  private setDialing(active: boolean): void {
    this.device?.setDialing?.(active);
  }
  rtcEstablished(): boolean {
    return this.rtcReady && (this.device?.rtcConnected?.() ?? true);
  }
  mute(muted: boolean): void {
    this.device?.mute?.(muted);
  }
  /** The page is unloading. The server keeps the call for a short window so a reload can resume. */
  leave(): Promise<void> {
    this.ended?.link?.flushFinish?.();
    const live = this.resumeToken && this.phase !== 'idle';
    if (live && this.welcome && this.socketReady) this.send({ type: 'leaving' });
    return this.finish(live ? 'leaving' : 'ended');
  }
  keepCall(): void {
    if (this.welcome) this.send({ type: 'keep_call', ...this.generations() });
  }
  stopPlayback(): void {
    this.device?.stop();
  }
  private haltCapture(device: typeof this.device, reason: string): void {
    const observation = captureOff(device, reason);
    if (this.welcome && observation)
      this.send({ type: 'diagnostic', ...this.generations(), ...observation });
  }
  /** The call is over at once. Its last sound and the cleanup go on behind the free page. */
  async finish(reason = 'ended', message?: string): Promise<void> {
    if (this.phase === 'idle') return;
    // The device's reports are dropped once the call ends, so the open one leaves first.
    this.device?.reportReception?.();
    const token = ++this.token;
    this.working.reset();
    this.done.reset();
    this.exchange = undefined;
    this.phase = 'idle';
    this.stopDiagnostics();
    this.stopDiagnostics = () => {};
    const device = this.device;
    this.setDialing(false);
    const link = this.link;
    const { leaving, finishLink, cancelReconnect } = endPlan(
      reason,
      this.socketReady,
      this.reconnecting,
    );
    const finalPosition = this.socketReady ? device?.finalPosition?.() : undefined;
    this.haltCapture(device, reason);
    if (!leaving) this.ports.resume?.write(undefined);
    this.socketReady = this.reconnecting = false;
    this.resumeToken = undefined;
    this.device = undefined;
    this.link = undefined;
    this.welcome = undefined;
    this.lastSpeech = undefined;
    this.ended = { device, link };
    const closed = finishCallAudio({
      device,
      link,
      finalPosition,
      reason,
      finishLink,
      playTone: !cancelReconnect && !leaving,
      everReady: this.everReady,
    });
    this.ports.closing?.(closed);
    this.ports.status(reason, message);
    // A newer call owns the status line.
    if (!(await closed) && token === this.token) this.ports.status('error');
  }
}

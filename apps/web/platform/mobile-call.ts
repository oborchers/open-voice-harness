import type { CallState } from '../state/call';

type AudioSession = EventTarget & { type: string; state: string };
type Action = MediaSessionAction | 'hangup' | 'togglemicrophone';
type CallMediaSession = Omit<MediaSession, 'setActionHandler'> & {
  setActionHandler(action: Action, handler: MediaSessionActionHandler | null): void;
  setMicrophoneActive?(active: boolean): Promise<void> | void;
};
type MobileWindow = Window & typeof globalThis;
export const keepAwakeKey = 'ovh.keepAwake';
const actions = ['hangup', 'togglemicrophone'] as const;

export class MobileCall {
  private phase: CallState['phase'] = 'idle';
  private active = false;
  private speaking = false;
  private muted = false;
  private interrupted = false;
  private label = '';
  /** What the microphone key last asked for, and what the phone last confirmed. */
  private wanted = true;
  private confirmed = true;
  private request = 0;
  private refused: (() => void) | undefined;
  private wakeEnabled: boolean;
  private lock: WakeLockSentinel | undefined;
  private requestingLock = false;
  private previousAudioType: string | undefined;
  /** The last sound of an ended call, which still needs the microphone and the audio session. */
  private sounding: Promise<unknown> | undefined;
  private readonly audio: AudioSession | undefined;
  private readonly media: CallMediaSession | undefined;
  readonly canWake: boolean;
  readonly tapForCapture: boolean;

  constructor(
    private readonly view: MobileWindow,
    private readonly record: (event: string, detail: string) => void,
    wakePreference: boolean | undefined,
  ) {
    const navigator = view.navigator as Navigator & { audioSession?: AudioSession };
    this.audio = navigator.audioSession;
    this.media = navigator.mediaSession;
    this.canWake = !!navigator.wakeLock;
    this.tapForCapture =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
    this.wakeEnabled = wakePreference ?? this.tapForCapture;
  }

  watch(returned: () => void): () => void {
    const page = this.view.document;
    const visibility = () => {
      this.record('visibilitychange', page.visibilityState);
      if (!page.hidden) foreground();
    };
    const foreground = () => {
      returned();
      void this.acquireLock();
    };
    const pageEvent = (event: PageTransitionEvent) => {
      this.record(event.type, event.persisted ? 'cached page' : 'regular page');
      if (event.type === 'pageshow') foreground();
    };
    const audio = () => {
      this.record('audio session', this.audio!.state);
      // A locked phone can resume what it had, so a hidden page is told too.
      returned();
    };
    page.addEventListener('visibilitychange', visibility);
    this.view.addEventListener('pagehide', pageEvent);
    this.view.addEventListener('pageshow', pageEvent);
    this.audio?.addEventListener('statechange', audio);
    return () => {
      page.removeEventListener('visibilitychange', visibility);
      this.view.removeEventListener('pagehide', pageEvent);
      this.view.removeEventListener('pageshow', pageEvent);
      this.audio?.removeEventListener('statechange', audio);
    };
  }

  begin(controls: { finish: () => void; toggleMute: () => void; refused?: () => void }): void {
    // A new capture starts switched on.
    this.wanted = this.confirmed = true;
    this.request++;
    this.refused = controls.refused;
    this.sounding = undefined;
    if (this.audio && this.tapForCapture) {
      this.previousAudioType ??= this.audio.type;
      this.setAudioType('play-and-record');
    }
    this.action('hangup', controls.finish);
    this.action('togglemicrophone', controls.toggleMute);
  }

  /** Keeps the phone's audio as it is until the ended call has played its last sound. */
  hold(sound: Promise<unknown>): void {
    this.sounding = sound;
    const done = () => {
      if (this.sounding !== sound) return;
      this.sounding = undefined;
      if (this.phase === 'idle') this.releaseAudio();
    };
    void sound.then(done, done);
  }

  update(state: CallState): void {
    this.phase = state.phase;
    this.interrupted = state.audioInterrupted === true;
    const active = !['idle', 'starting'].includes(state.phase);
    const newlyActive = active && !this.active;
    this.active = active;
    if (newlyActive) void this.acquireLock();
    if (state.phase === 'idle') this.end();
    else if (active) this.updateMedia();
  }

  audioInterrupted(): boolean {
    // Muting ends the shared recording session on iOS, which reports it as interrupted.
    return this.audio?.state === 'interrupted' && !this.muted;
  }

  hidden(): boolean {
    return this.view.document.hidden;
  }

  /** In the person's tap, the only moment in which Safari switches a microphone on. */
  reactivate(): void {
    if (this.active && !this.muted) this.switchMicrophone(true);
  }

  audioState(): string {
    return this.audio?.state ?? 'unavailable';
  }

  output(speaking: boolean): void {
    if (speaking !== this.speaking) this.record('playback', speaking ? 'active' : 'quiet');
    this.speaking = speaking;
    if (this.active) this.updateMedia();
  }

  mute(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    if (this.active) this.updateMedia();
  }

  private updateMedia(): void {
    const media = this.media;
    if (!media || !this.view.MediaMetadata) return;
    const label = this.mediaLabel();
    if (label !== this.label) this.setMetadata(media, label);
    // The microphone follows the mute button only. Safari switches it back on only in a tap on a
    // visible page, so nothing that happens by itself, such as a lost connection, may switch it off.
    if (this.wanted === this.muted) this.switchMicrophone(!this.muted);
  }

  private switchMicrophone(active: boolean): void {
    this.wanted = active;
    const own = ++this.request;
    // Called at once: a tap counts only for what runs within it.
    void new Promise<void>((resolve) => resolve(this.media?.setMicrophoneActive?.(active))).then(
      () => {
        if (own === this.request) this.confirmed = active;
        // A late answer may have undone a newer wish, so that is stated again.
        else if (active !== this.wanted) this.switchMicrophone(this.wanted);
      },
      () => {
        // Some browsers expose this method but reject every change, which loses nothing.
        if (own === this.request && active && !this.confirmed) this.refused?.();
      },
    );
  }

  private setAudioType(type: string): void {
    try {
      if (this.audio) this.audio.type = type;
    } catch {
      // Audio routing is optional and must not interrupt call setup or cleanup.
    }
  }

  private setMetadata(media: CallMediaSession, label: string): void {
    this.label = label;
    media.metadata = new this.view.MediaMetadata({
      title: 'OVH',
      artist: label,
      artwork: [{ src: '/icons/ovh-512.png', sizes: '512x512', type: 'image/png' }],
    });
    media.playbackState = 'playing';
  }

  private mediaLabel(): string {
    if (this.interrupted) return 'Audio interrupted';
    if (this.phase === 'reconnecting') return 'Reconnecting';
    if (this.speaking) return 'Speaking';
    if (this.muted) return 'Microphone muted';
    if (this.phase === 'standby') return 'Standing by';
    return 'Listening';
  }

  keepAwake(enabled?: boolean): boolean {
    if (enabled !== undefined) {
      this.wakeEnabled = enabled;
      if (enabled) void this.acquireLock();
      else this.releaseLock();
    }
    return this.wakeEnabled;
  }

  private async acquireLock(): Promise<void> {
    if (
      !this.canWake ||
      !this.wakeEnabled ||
      !this.active ||
      this.view.document.hidden ||
      this.requestingLock ||
      (this.lock && !this.lock.released)
    )
      return;
    this.requestingLock = true;
    try {
      const lock = await this.view.navigator.wakeLock.request('screen');
      if (!this.active || !this.wakeEnabled || this.view.document.hidden) await lock.release();
      else this.lock = lock;
    } catch {
      this.record('wake lock', 'unavailable');
    } finally {
      this.requestingLock = false;
    }
  }

  private releaseLock(): void {
    if (this.lock) void this.lock.release().catch(() => {});
    this.lock = undefined;
  }

  private action(action: Action, handler: MediaSessionActionHandler | null): void {
    try {
      this.media?.setActionHandler(action, handler);
    } catch {
      // A browser exposing Media Session may still reject individual actions.
    }
  }

  private end(): void {
    this.releaseLock();
    actions.forEach((action) => this.action(action, null));
    this.speaking = this.muted = false;
    this.refused = undefined;
    if (!this.sounding) this.releaseAudio();
  }

  /** The system's microphone switch and audio route wait for the last sound of the call. */
  private releaseAudio(): void {
    this.label = '';
    if (this.previousAudioType !== undefined) {
      this.setAudioType(this.previousAudioType);
      this.previousAudioType = undefined;
    }
    if (this.media) {
      this.media.metadata = null;
      this.media.playbackState = 'none';
      this.switchMicrophone(false);
    }
  }
}

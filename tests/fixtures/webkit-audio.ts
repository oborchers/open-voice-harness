/**
 * The audio rules of Safari on iPhone that our recovery depends on, taken from WebKit's source.
 * Only rules that the source states are modeled. Everything else is permitted.
 *
 * W = https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source
 * This is WebKit main of 2026-12-25. The version on a phone can differ.
 */
type Capture = 'none' | 'active' | 'muted' | 'interrupted';

const denied = (name: string, message: string) => Promise.reject(new DOMException(message, name));

export function webkitAudio() {
  let hidden = false;
  let tapping = false;
  let interrupted = false;
  /** The page switched the microphone off through the media session. */
  let switchedOff = false;
  const tracks = new Set<ReturnType<typeof makeTrack>>();
  const contexts = new Set<ReturnType<typeof makeContext>>();
  const elements = new Set<ReturnType<typeof makeElement>>();
  const waiting: (() => void)[] = [];
  /** Playback that only a tap starts again, as after some calls or Siri. */
  let tapDemand: 'none' | 'play' | 'resume' = 'none';
  let captureRequests = 0;
  let held: Promise<void> | undefined;
  let paused: ReturnType<typeof makeElement>[] = [];
  const page = Object.defineProperties(new EventTarget(), {
    hidden: { get: () => hidden },
    visibilityState: { get: () => (hidden ? 'hidden' : 'visible') },
  }) as EventTarget & { readonly hidden: boolean; readonly visibilityState: DocumentVisibilityState };
  const session = Object.assign(new EventTarget(), { type: 'auto', state: 'inactive' });

  // W/WebCore/page/MediaProducer.h#L133: capture counts while active or muted, not interrupted.
  // W/WebCore/Modules/mediastream/MediaStreamTrack.cpp#L453-L456: muted wins over interrupted.
  function capture(): Capture {
    if (![...tracks].some((track) => track.readyState === 'live')) return 'none';
    if (switchedOff) return 'muted';
    return interrupted ? 'interrupted' : 'active';
  }
  const capturing = () => capture() === 'active' || capture() === 'muted';

  function setMuted(muted: boolean): void {
    for (const track of tracks) {
      if (track.readyState !== 'live' || track.muted === muted) continue;
      track.muted = muted;
      (muted ? track.onmute : track.onunmute)?.();
    }
  }

  function makeTrack() {
    const track = {
      kind: 'audio' as const,
      enabled: true,
      muted: false,
      readyState: 'live' as 'live' | 'ended',
      onmute: null as (() => void) | null,
      onunmute: null as (() => void) | null,
      onended: null as (() => void) | null,
      getSettings: (): MediaTrackSettings => ({ sampleRate: 48000, channelCount: 1 }),
      stop() {
        track.readyState = 'ended';
      },
    };
    tracks.add(track);
    return track;
  }

  /** A capture that a tap granted earlier. */
  function capturedStream(): MediaStream {
    const track = makeTrack();
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream;
  }

  const mediaDevices = {
    // W/WebCore/Modules/mediastream/MediaDevices.cpp#L212: a request of a hidden page starts when
    // the page becomes visible.
    getUserMedia(_constraints?: MediaStreamConstraints): Promise<MediaStream> {
      captureRequests++;
      // W/WebKit/UIProcess/UserMediaPermissionRequestManagerProxy.cpp#L501: a capture that the
      // page switched off is not granted again without the permission prompt. No test answers it.
      if (switchedOff) return new Promise(() => {});
      // Nothing is captured before the grant, so the page gets no right to play from it.
      const grant = () =>
        new Promise<MediaStream>((resolve) => {
          const start = () => resolve(capturedStream());
          if (hidden) waiting.push(start);
          else start();
        });
      return held ? held.then(grant) : grant();
    },
  };

  const handlers = new Map<string, (() => void) | null>();
  const mediaSession = {
    metadata: null as MediaMetadataInit | null,
    playbackState: 'none',
    setActionHandler(action: string, handler: (() => void) | null) {
      handlers.set(action, handler);
    },
    // W/WebCore/Modules/mediasession/MediaSession.cpp#L672: on only in a tap on a visible page,
    // off at any time. #L683: without a capture nothing happens.
    setMicrophoneActive: (active: boolean): Promise<void> => {
      if (active && (hidden || !tapping))
        return denied('InvalidStateError', 'Activating capture needs a user gesture');
      if (capturing()) {
        switchedOff = !active;
        setMuted(!active);
      }
      return Promise.resolve();
    },
  };

  function makeElement() {
    // A tap that played an element lifts its gesture requirement.
    // W/WebCore/html/HTMLMediaElement.cpp#L4768
    let unlocked = false;
    const element = {
      autoplay: false,
      muted: false,
      volume: 1,
      paused: true,
      srcObject: null as MediaStream | null,
      onpause: null as (() => void) | null,
      onplaying: null as (() => void) | null,
      setAttribute(_name: string, _value: string) {},
      play: (): Promise<void> => {
        // W/WebCore/html/MediaElementSession.cpp#L509-L513: a media stream plays without a tap
        // while the page captures or already plays audio. #L565: otherwise only muted.
        const stream = element.srcObject !== null;
        // Only an element that is heard counts: HTMLMediaElement.cpp#L9950-L9963.
        const playing = [...elements].some(
          (other) => other !== element && !other.paused && !other.muted && other.volume > 0,
        );
        const silent = element.muted || !element.volume;
        if (tapDemand === 'play' && !tapping)
          return denied('NotAllowedError', 'A user gesture is required');
        if (!(tapping || unlocked || silent || (stream && (capturing() || playing))))
          return denied('NotAllowedError', 'A user gesture is required');
        unlocked ||= tapping;
        element.paused = false;
        if (tapping) tapDemand = 'none';
        queueMicrotask(() => element.onplaying?.());
        return Promise.resolve();
      },
      pause() {
        if (element.paused) return;
        element.paused = true;
        queueMicrotask(() => element.onpause?.());
      },
    };
    elements.add(element);
    return element;
  }

  function makeContext() {
    const resumes: (() => void)[] = [];
    // W/WebCore/Modules/webaudio/AudioContext.cpp#L98-L105, #L784-L790: audio starts only with
    // a tap or while the page captures, and the permission then stays with the context.
    let allowed = tapping || capturing();
    const initial = () => {
      if (interrupted) return 'interrupted';
      return allowed ? 'running' : 'suspended';
    };
    const listeners = new EventTarget();
    const context = {
      state: initial() as AudioContextState,
      onstatechange: null as (() => void) | null,
      addEventListener: listeners.addEventListener.bind(listeners),
      removeEventListener: listeners.removeEventListener.bind(listeners),
      resumes,
      // W/WebCore/Modules/webaudio/AudioContext.cpp#L337-L340: while playback may not begin the
      // promise stays open. It does not reject.
      /** Also used when an interruption ends: AudioContext.cpp#L753-L757 checks again. */
      mayRun: () =>
        tapDemand === 'resume' ? tapping : (allowed ||= tapping || capturing()),
      resume(): Promise<void> {
        if (!context.mayRun() || interrupted) return new Promise((resolve) => resumes.push(resolve));
        context.change('running');
        return Promise.resolve();
      },
      change(state: AudioContextState) {
        if (context.state === state || context.state === 'closed') return;
        context.state = state;
        // A refused resume() is a reaction to the running state: AudioContext.cpp#L337-L340.
        if (state === 'running') resumes.splice(0).forEach((resolve) => resolve());
        context.onstatechange?.();
        listeners.dispatchEvent(new Event('statechange'));
      },
    };
    contexts.add(context);
    return context;
  }

  /** The system ends the capture for good, for example when the input disappears. */
  function endCapture(): void {
    for (const track of tracks) {
      if (track.readyState !== 'live') continue;
      track.readyState = 'ended';
      track.onended?.();
    }
  }

  function sessionState(state: string): void {
    session.state = state;
    session.dispatchEvent(new Event('statechange'));
  }

  return {
    document: page,
    audioSession: session,
    mediaDevices,
    mediaSession,
    handlers,
    element: makeElement,
    context: makeContext,
    capture,
    endCapture,
    grant: capturedStream,
    /** A test's own track is the page's capture: ending or muting it counts here. */
    adopt: (track: MediaStreamTrack) => {
      tracks.add(track as unknown as ReturnType<typeof makeTrack>);
    },
    get captureRequests() {
      return captureRequests;
    },
    /** New captures take until the returned function is called. */
    delayCapture(): () => void {
      let grant!: () => void;
      held = new Promise<void>((resolve) => (grant = resolve));
      return () => {
        held = undefined;
        grant();
      };
    },
    /** The phone stops playing and refuses to start again without a tap. */
    refusePlayback(): void {
      tapDemand = 'play';
      for (const element of elements) element.pause();
    },
    /** The audio context stops, and resume() stays open until a tap. */
    stallPlayback(): void {
      tapDemand = 'resume';
      for (const context of contexts) context.change('suspended');
    },
    /** Something pauses the voice, which the phone lets resume by itself. */
    pausePlayback(): void {
      for (const element of elements) element.pause();
    },
    get tapping() {
      return tapping;
    },
    /**
     * Runs `action` as the handler of a tap. Only its synchronous part counts. WebKit also lets
     * play() and audio start for a short while after it, so this is stricter than a phone there.
     */
    tap<T>(action: () => T): T {
      tapping = true;
      try {
        return action();
      } finally {
        tapping = false;
      }
    },
    visible: (visible: boolean): void => {
      if (hidden === !visible) return;
      hidden = !visible;
      page.dispatchEvent(new Event('visibilitychange'));
      if (visible) waiting.splice(0).forEach((start) => start());
    },
    /** The system takes the audio, for example for a phone call. */
    interrupt(): void {
      interrupted = true;
      setMuted(true);
      sessionState('interrupted');
      for (const context of contexts) context.change('interrupted');
      paused = [...elements].filter((element) => !element.paused);
      for (const element of paused) element.pause();
    },
    /**
     * The system hands the audio back and lets the page resume, its friendliest case. What was
     * running resumes. A play() that was refused meanwhile is not repeated.
     * W/WebCore/Modules/webaudio/AudioContext.cpp#L741-L772,
     * W/WebCore/html/HTMLMediaElement.cpp#L10000-L10009
     */
    endInterruption(): void {
      interrupted = false;
      setMuted(switchedOff);
      sessionState('active');
      for (const context of contexts) {
        if (context.state === 'interrupted')
          context.change(context.mayRun() ? 'running' : 'suspended');
      }
      for (const element of paused.splice(0))
        if (element.srcObject) void element.play().catch(() => {});
    },
  };
}

export type WebKitAudio = ReturnType<typeof webkitAudio>;

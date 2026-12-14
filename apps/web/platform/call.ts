import type { ClientPorts } from '../client/ports';
import type { AudioContext } from '@ovh/core/contracts';
import { diagnosticMessage } from '@ovh/core/contracts';
import { VoiceClient } from '../client/controller';
import type { CallState, Phase } from '../state/call';
import { BrowserDevice } from './device';
import { ApiError } from './api';
import { connectBrowser, browserScheduler } from './network';
import type { MobileCall } from './mobile-call';

export interface Call {
  /** Runs in the user's tap. The conversation is selected after microphone permission. */
  start(select: (current: () => boolean) => Promise<void>): void;
  stopPlayback(): void;
  mute(muted: boolean): void;
  finish(this: void): void;
  resumeAudio?(this: void): void;
  watch?(): () => void;
}
interface CallClient {
  mute(muted: boolean): void;
  readonly phase: Phase;
  start(): Promise<void>;
  stopPlayback(): void;
  finish(): Promise<void>;
  audioInterrupted?(): boolean;
  resumeAudio?(): Promise<void> | undefined;
}
type RecordEvent = (event: string, detail: string) => void;
interface CallEffects {
  mobile?: MobileCall;
  record?: RecordEvent;
  health: () => void;
  output: (playing: boolean) => void;
  context: (snapshot: AudioContext | undefined) => void;
}
/** `claim` binds a device to the selection of the start that created it. */
export type ClientFactory = (
  status: (key: string, message?: string) => void,
  claim: () => () => Promise<void>,
  effects: CallEffects,
) => CallClient;

function startFailure(error: unknown): string {
  if (error instanceof ApiError && error.code === 'setup_required') return 'setup_required';
  if (!(error instanceof Error)) return 'audio_start_failed';
  if (error.name === 'NotAllowedError') return 'microphone_blocked';
  if (error.name === 'NotFoundError') return 'microphone_missing';
  return 'audio_start_failed';
}

const diagnosticEvents: NonNullable<ClientPorts['diagnosticEvents']> = (record) => {
  const error = (event: ErrorEvent) =>
    record('error', event.message || diagnosticMessage(event.error), crypto.randomUUID());
  const rejection = (event: PromiseRejectionEvent) =>
    record('unhandledrejection', diagnosticMessage(event.reason), crypto.randomUUID());
  globalThis.addEventListener?.('error', error);
  globalThis.addEventListener?.('unhandledrejection', rejection);
  return () => {
    globalThis.removeEventListener?.('error', error);
    globalThis.removeEventListener?.('unhandledrejection', rejection);
  };
};

const voiceClient: ClientFactory = (status, claim, { mobile, record, health, output, context }) =>
  new VoiceClient({
    status,
    startFailure,
    diagnosticEvents,
    connect: connectBrowser,
    scheduler: browserScheduler,
    startupClock: () => performance.timeOrigin + performance.now(),
    health,
    output,
    context,
    ...(record ? { record } : {}),
    device: (events) => {
      const device = new BrowserDevice(events, undefined, mobile?.tapForCapture);
      const prepare = device.prepare.bind(device);
      const select = claim();
      device.prepare = async () => {
        await prepare();
        await select();
      };
      return device;
    },
  });

/** Whether provider audio is coming out of this device. */
function playbackSignal(mobile: MobileCall | undefined, changed: () => void) {
  const signal = {
    playing: false,
    report(this: void, next: boolean) {
      mobile?.output(next);
      // The player reports on every progress tick, only a change is news.
      if (next === signal.playing) return;
      signal.playing = next;
      changed();
    },
  };
  return signal;
}

export function createCall(
  changed: (state: CallState) => void,
  factory = voiceClient,
  options: Omit<CallEffects, 'health' | 'output' | 'context'> = {},
): Call {
  const { mobile, record } = options;
  let pending: () => Promise<void> = () => Promise.resolve();
  let attempt = 0;
  let recovering = false;
  let notice: Pick<CallState, 'status' | 'message'> = { status: '' };
  let muted = false;
  let interrupted = false;
  let snapshot: AudioContext | undefined;
  const publish = () => {
    const state = {
      ...callState(client.phase, notice, muted, interrupted, speaker.playing),
      ...(snapshot ? { context: snapshot } : {}),
    };
    mobile?.update(state);
    changed(state);
  };
  const report = (next: string, detail?: string) => {
    if (client.phase === 'idle' || client.phase === 'ending') {
      muted = interrupted = speaker.playing = false;
      snapshot = undefined;
    }
    notice = callNotice(client.phase, next, detail, !interrupted && !!mobile?.tapForCapture);
    record?.('call', `${client.phase} / ${notice.status}`);
    publish();
  };
  const health = () => {
    if (!mobile?.tapForCapture || client.phase === 'idle' || client.phase === 'ending') return;
    const next = mobile.audioInterrupted() || client.audioInterrupted?.() === true;
    if (next === interrupted) return;
    interrupted = next;
    record?.('audio recovery', next ? 'needed' : 'ready');
    if (!next && ['interrupted', 'suspended', 'audio_resume_failed'].includes(notice.status))
      notice = { status: client.phase };
    publish();
  };
  const speaker = playbackSignal(mobile, publish);
  const client = factory(report, () => pending, {
    ...options,
    health,
    output: speaker.report,
    context(next) {
      if (next === snapshot) return;
      snapshot = next;
      publish();
    },
  });
  const call: Call = {
    start(next) {
      if (client.phase !== 'idle') return;
      const own = ++attempt;
      const current = () => own === attempt;
      pending = () => (current() ? next(current) : Promise.resolve());
      mobile?.begin({ finish: call.finish, toggleMute: () => call.mute(!muted) });
      void client.start().catch((error: unknown) => report(startFailure(error)));
    },
    stopPlayback: () => client.stopPlayback(),
    mute(next) {
      muted = next;
      mobile?.mute(next);
      client.mute(next);
      publish();
    },
    finish() {
      attempt++;
      recovering = false;
      void client.finish().catch(() => report('audio_close_failed'));
    },
    resumeAudio() {
      if (!interrupted || recovering) return;
      const own = attempt;
      recovering = true;
      record?.('audio recovery', 'resume tapped');
      void Promise.resolve(client.resumeAudio?.()).then(
        () => {
          if (own !== attempt) return;
          recovering = false;
          health();
        },
        () => {
          if (own !== attempt) return;
          recovering = false;
          report('audio_resume_failed');
        },
      );
    },
    ...(mobile ? { watch: () => mobile.watch(health) } : {}),
  };
  return call;
}

function callNotice(phase: Phase, next: string, message: string | undefined, covered: boolean) {
  // Where a tap resumes capture, the recovery control replaces the raw device state.
  const status = covered && ['suspended', 'interrupted'].includes(next) ? phase : next;
  return message ? { status, message } : { status };
}

function callState(
  phase: Phase,
  notice: Pick<CallState, 'status' | 'message'>,
  muted: boolean,
  audioInterrupted: boolean,
  playing: boolean,
): CallState {
  return {
    phase,
    ...notice,
    ...(muted ? { muted } : {}),
    ...(audioInterrupted ? { audioInterrupted } : {}),
    ...(playing && phase !== 'idle' ? { playing } : {}),
  };
}

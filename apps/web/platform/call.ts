import { VoiceClient } from '../client/controller';
import type { CallState, Phase } from '../state/call';
import { BrowserDevice } from './device';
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
}
/** `claim` binds a device to the selection of the start that created it. */
export type ClientFactory = (
  status: (key: string) => void,
  claim: () => () => Promise<void>,
  effects: CallEffects,
) => CallClient;

const voiceClient: ClientFactory = (status, claim, { mobile, record, health }) =>
  new VoiceClient({
    status,
    connect: connectBrowser,
    scheduler: browserScheduler,
    health,
    output: (playing) => mobile?.output(playing),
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

export function createCall(
  changed: (state: CallState) => void,
  factory = voiceClient,
  options: Omit<CallEffects, 'health'> = {},
): Call {
  const { mobile, record } = options;
  let pending: () => Promise<void> = () => Promise.resolve();
  let attempt = 0;
  let recovering = false;
  let status = '';
  let muted = false;
  let interrupted = false;
  const publish = () => {
    const state = callState(client.phase, status, muted, interrupted);
    mobile?.update(state);
    changed(state);
  };
  const report = (next: string) => {
    if (client.phase === 'idle' || client.phase === 'ending') muted = interrupted = false;
    status =
      !interrupted && mobile?.tapForCapture && ['suspended', 'interrupted'].includes(next)
        ? client.phase
        : next;
    record?.('call', `${client.phase} / ${status}`);
    publish();
  };
  const health = () => {
    if (!mobile?.tapForCapture || client.phase === 'idle' || client.phase === 'ending') return;
    const next = mobile.audioInterrupted() || client.audioInterrupted?.() === true;
    if (next === interrupted) return;
    interrupted = next;
    record?.('audio recovery', next ? 'needed' : 'ready');
    if (!next && ['interrupted', 'suspended', 'audio_resume_failed'].includes(status))
      status = client.phase;
    publish();
  };
  const client = factory(report, () => pending, { ...options, health });
  const call: Call = {
    start(next) {
      if (client.phase !== 'idle') return;
      const own = ++attempt;
      const current = () => own === attempt;
      pending = () => (current() ? next(current) : Promise.resolve());
      mobile?.begin({ finish: call.finish, toggleMute: () => call.mute(!muted) });
      void client.start().catch(() => report('audio_start_failed'));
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

function callState(
  phase: Phase,
  status: string,
  muted: boolean,
  audioInterrupted: boolean,
): CallState {
  return {
    phase,
    status,
    ...(muted ? { muted } : {}),
    ...(audioInterrupted ? { audioInterrupted } : {}),
  };
}

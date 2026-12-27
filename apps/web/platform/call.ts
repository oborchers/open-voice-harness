import type { AudioPaths, ClientPorts } from '../client/ports';
import type { AudioContext, AudioKey, Scheduler } from '@ovh/core/contracts';
import { diagnosticMessage } from '@ovh/core/contracts';
import { VoiceClient } from '../client/controller';
import type { CallState, Phase } from '../state/call';
import { BrowserDevice, deviceEnvironment } from './device';
import { ApiError } from './api';
import {
  connectBrowser,
  browserScheduler,
  watchBrowserNetwork,
  checkBrowserConnection,
} from './network';
import { AudioRecovery } from './audio-recovery';
import type { MobileCall } from './mobile-call';
import { callResume } from './call-resume';
import { diagnosticPorts } from './diagnostic-ports';
import { CallKeys } from './call-keys';
import { microphoneMemory, type MicrophoneMemory } from './microphone-memory';
import { startSelections, type Select, type Selection } from './start-selection';

export interface Call {
  /** Runs in the user's tap. The conversation is selected beside or after the microphone. */
  start(
    select: Select,
    exchanged?: () => void,
    /** The token of a call that survived a reload of this tab. */
    resumeToken?: string,
  ): void;
  /** Restore a call after a reload, waiting for a tap when this device needs one. */
  restore?(token: string): void;
  expireReload?(this: void): void;
  stopPlayback(): void;
  mute(muted: boolean): void;
  /** Turns the call sound off or on. The microphone stays as it is. */
  setSound(off: boolean): void;
  finish(this: void): void;
  /** The page is unloading: a reload can take the call back, closing the tab ends it. */
  leave?(this: void): void;
  keepCall?(this: void): void;
  resumeAudio?(this: void): void;
  watch?(): () => void;
}
interface CallClient {
  mute(muted: boolean): void;
  setSound?(off: boolean): void;
  readonly phase: Phase;
  start(exchanged?: () => void, resumeToken?: string): Promise<void>;
  stopPlayback(): void;
  finish(): Promise<void>;
  leave?(): Promise<void>;
  keepCall?(): void;
  audioPaths?(): AudioPaths | undefined;
  audioDiagnostics?(): string | undefined;
  restartAudio?(newCapture: boolean): Promise<void> | undefined;
  resumeAudio?(): Promise<void> | undefined;
}
type RecordEvent = (event: string, detail: string) => void;

function withReloadResume(
  call: Call,
  tapRequired: boolean,
  report: (status: string) => void,
): Call {
  let pending: string | undefined;
  const start = (token: string) => call.start(() => Promise.resolve(), undefined, token);
  const dismiss = (status: string) => {
    pending = undefined;
    callResume.write();
    report(status);
  };
  return {
    ...call,
    start(next, exchanged, token) {
      if (!pending) call.start(next, exchanged, token);
    },
    restore(token) {
      if (pending) return;
      if (!tapRequired) return start(token);
      pending = token;
      report('reload_resume');
    },
    expireReload() {
      if (pending) dismiss('resume_expired');
    },
    finish() {
      if (pending) dismiss('ended');
      else call.finish();
    },
    leave() {
      if (!pending) call.leave?.();
    },
    resumeAudio() {
      if (!pending) return call.resumeAudio?.();
      const token = pending;
      pending = undefined;
      start(token);
    },
  };
}

interface CallEffects {
  /** Times how long audio may stay away before the call offers a tap. */
  scheduler?: Scheduler;
  mobile?: MobileCall;
  record?: RecordEvent;
  microphone?: () => string | undefined;
  audioOutput?: () => string | undefined;
  memory?: MicrophoneMemory;
  health: () => void;
  running: () => Promise<void>;
  key: (action: AudioKey['action']) => void;
  output: (playing: boolean) => void;
  context: (snapshot: AudioContext | undefined) => void;
}
/** `claim` binds a device to the selection of the start that created it. */
export type ClientFactory = (
  status: (key: string, message?: string) => void,
  claim: () => Selection,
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

const voiceClient: ClientFactory = (status, claim, effects) => {
  let device: BrowserDevice | undefined;
  const client = browserClient(status, claim, effects, (opened) => (device = opened));
  // The sound key belongs to the device. The client only starts and ends the call.
  return Object.assign(client, { setSound: (off: boolean) => device?.setSound(off) });
};

function browserClient(
  status: Parameters<ClientFactory>[0],
  claim: Parameters<ClientFactory>[1],
  {
    mobile,
    record,
    microphone,
    audioOutput,
    health,
    running,
    key,
    output,
    context,
    memory = microphoneMemory,
  }: Parameters<ClientFactory>[2],
  opened: (device: BrowserDevice) => void,
): VoiceClient {
  return new VoiceClient(
    diagnosticPorts({
      status,
      startFailure: (error) => {
        const reason = startFailure(error);
        // The next start asks for the microphone first again.
        if (reason === 'microphone_blocked' || reason === 'microphone_missing') memory.write(false);
        return reason;
      },
      diagnosticEvents,
      resume: callResume,
      connect: connectBrowser,
      networkEvents: watchBrowserNetwork,
      checkConnection: checkBrowserConnection,
      scheduler: browserScheduler,
      startupClock: () => performance.timeOrigin + performance.now(),
      health,
      audioRunning: running,
      closing: (closed) => mobile?.hold(closed),
      key,
      output,
      context,
      ...(record ? { record } : {}),
      device: (events) => {
        const deviceId = microphone?.();
        const sink = audioOutput?.() ?? '';
        const device = new BrowserDevice(
          {
            ...events,
            startup(phase, detail) {
              if (phase === 'microphone_opened') memory.write(true);
              events.startup?.(phase, detail);
            },
          },
          {
            ...deviceEnvironment,
            microphone: () => deviceEnvironment.microphone(deviceId),
            audioOutput: sink,
          },
          mobile?.tapForCapture,
        );
        opened(device);
        return Object.assign(device, { select: claim() });
      },
    }),
  );
}

function callSignals(mobile: MobileCall | undefined, changed: () => void) {
  const values: Pick<CallState, 'playing' | 'context' | 'idleWarning' | 'providerWarning'> = {};
  return {
    values,
    reset(this: void) {
      delete values.playing;
      delete values.context;
      delete values.idleWarning;
      delete values.providerWarning;
    },
    warning(this: void, key: string, detail?: string) {
      if (key === 'idle_warning_cleared') delete values.idleWarning;
      else if (key === 'idle_warning') values.idleWarning = detail ?? 'The call is about to end.';
      else if (key === 'provider_expiring')
        values.providerWarning = detail ?? 'The voice provider is about to disconnect.';
      else if (key === 'voice_replaced' && detail) values.providerWarning = detail;
      else return false;
      changed();
      return true;
    },
    output(this: void, playing: boolean) {
      mobile?.output(playing);
      // The page reports the output repeatedly, only a change is news.
      if (playing === (values.playing === true)) return;
      if (playing) values.playing = true;
      else delete values.playing;
      changed();
    },
    context(this: void, snapshot: AudioContext | undefined) {
      const clearWarning = values.providerWarning !== undefined && snapshot === undefined;
      if (snapshot === values.context && !clearWarning) return;
      if (clearWarning) delete values.providerWarning;
      if (snapshot) values.context = snapshot;
      else delete values.context;
      changed();
    },
  };
}

export function createCall(
  changed: (state: CallState) => void,
  factory = voiceClient,
  options: Omit<CallEffects, 'health' | 'running' | 'key' | 'output' | 'context'> = {},
): Call {
  const { mobile, record, memory = microphoneMemory } = options;
  const selections = startSelections(memory, options.scheduler);
  let pending: Selection = (microphone) => microphone;
  let attempt = 0;
  let notice: Pick<CallState, 'status' | 'message'> = { status: '' };
  const keys = new CallKeys({ client: () => client, mobile, record, changed: () => publish() });
  const publish = () => {
    const state = callState(client.phase, notice, keys, recovery, values);
    mobile?.update(state);
    changed(state);
  };
  const report = (next: string, detail?: string) => {
    if (warning(next, detail)) return;
    if (client.phase === 'idle') {
      keys.reset();
      reset();
      recovery.reset();
    }
    const covered = !recovery.tapNeeded && !!mobile?.tapForCapture;
    notice = callNotice(client.phase, next, detail, covered, record);
    publish();
  };
  const health = () => recovery.check();
  const recovery = phoneRecovery(
    () => client,
    options,
    (tapNeeded) => {
      if (!tapNeeded && ['interrupted', 'suspended', 'audio_resume_failed'].includes(notice.status))
        notice = { status: client.phase };
      publish();
    },
  );
  const { values, reset, warning, ...observations } = callSignals(mobile, publish);
  const key = (action: AudioKey['action']) => press(call, action);
  const running = () => recovery.running();
  const client = factory(report, () => pending, {
    ...options,
    health,
    running,
    key,
    ...observations,
  });
  const end = (close: () => Promise<void>) => {
    recovery.reset();
    attempt++;
    void close().catch(() => report('audio_close_failed'));
  };
  const call: Call = {
    start(next, exchanged, resumeToken) {
      if (client.phase !== 'idle') return;
      const own = ++attempt;
      const current = () => own === attempt;
      pending = selections(next, current, !!resumeToken);
      mobile?.begin({
        finish: call.finish,
        toggleMute: () => call.mute(!keys.muted),
        refused: () => recovery.refuse(),
      });
      void client.start(exchanged, resumeToken).catch((e: unknown) => report(startFailure(e)));
    },
    stopPlayback: () => client.stopPlayback(),
    mute(next) {
      keys.mute(next);
      health();
    },
    setSound: (off) => keys.setSound(off),
    finish: () => end(() => client.finish()),
    leave: () => end(() => (client.leave ?? client.finish).call(client)),
    keepCall: () => client.keepCall?.(),
    resumeAudio: audioTap({ client, recovery, mobile, record, report }, () => attempt),
    ...(mobile ? { watch: () => mobile.watch(health) } : {}),
  };
  return withReloadResume(call, !!mobile?.tapForCapture, report);
}

/** A key the server asks for does what the person's tap does. */
function press(call: Call, action: AudioKey['action']): void {
  if (action === 'microphone_off') call.mute(true);
  else call.setSound(action === 'sound_off');
}

function phoneRecovery(
  client: () => CallClient,
  {
    mobile,
    record,
    scheduler = browserScheduler,
  }: Pick<CallEffects, 'mobile' | 'record' | 'scheduler'>,
  changed: (tapNeeded: boolean) => void,
): AudioRecovery {
  const recovery: AudioRecovery = new AudioRecovery({
    read: () => phoneAudio(client(), mobile),
    hidden: () => mobile?.hidden() === true,
    restart: (newCapture) => client().restartAudio?.(newCapture),
    scheduler,
    changed() {
      const { tapNeeded, restoring } = recovery;
      record?.('audio recovery', tapNeeded ? 'needed' : restoring ? 'restoring' : 'ready');
      changed(tapNeeded);
    },
  });
  return recovery;
}

/** Only a phone needs a tap for its audio, and only while a call runs. */
function phoneAudio(client: CallClient, mobile: MobileCall | undefined): AudioPaths | undefined {
  if (!mobile?.tapForCapture || client.phase === 'idle') return;
  const paths = client.audioPaths?.();
  return paths && { ...paths, held: paths.held || mobile.audioInterrupted() };
}

/** The tap on Resume audio. `attempt` changes when the call that was tapped is over. */
function audioTap(
  call: {
    client: CallClient;
    recovery: AudioRecovery;
    mobile: MobileCall | undefined;
    record: RecordEvent | undefined;
    report: (status: string) => void;
  },
  attempt: () => number,
): () => void {
  let taps = 0;
  return () => {
    if (!call.recovery.tapNeeded) return;
    // A tap that the phone never answers must not take the next one away.
    const own = attempt();
    const tap = ++taps;
    const current = () => own === attempt() && tap === taps;
    call.record?.('audio recovery', 'resume tapped');
    // Both start within the tap.
    call.mobile?.reactivate();
    void Promise.resolve(call.client.resumeAudio?.()).then(
      () => current() && call.recovery.tapped(),
      () => current() && call.report('audio_resume_failed'),
    );
  };
}

function callNotice(
  phase: Phase,
  next: string,
  message: string | undefined,
  covered: boolean,
  record: RecordEvent | undefined,
) {
  // Where a tap resumes capture, the recovery control replaces the raw device state.
  const status = covered && ['suspended', 'interrupted'].includes(next) ? phase : next;
  record?.('call', `${phase} / ${status}`);
  return message ? { status, message } : { status };
}

function callState(
  phase: Phase,
  notice: Pick<CallState, 'status' | 'message'>,
  controls: { muted: boolean; soundOff: boolean },
  audio: { tapNeeded: boolean; restoring: boolean },
  signals: Pick<CallState, 'playing' | 'context' | 'idleWarning' | 'providerWarning'>,
): CallState {
  const waitingForTap = notice.status === 'reload_resume';
  // A connected call that nobody can hear yet is still being restored.
  const shown = phase === 'active' && audio.restoring ? 'reconnecting' : phase;
  return {
    phase: waitingForTap ? 'starting' : shown,
    ...notice,
    ...(phase === 'idle' ? {} : signals),
    ...(controls.muted ? { muted: true } : {}),
    ...(controls.soundOff ? { soundOff: true } : {}),
    ...(audio.tapNeeded || waitingForTap ? { audioInterrupted: true } : {}),
  };
}

import { callLabel } from '../state/call';
import type { CallState } from '../state/call';
import { displayedCallLabel } from './active-call';
import type { DisplayedCall } from './active-call';

/** What the dock reads from the workspace. */
export interface DockInput {
  /** A call runs in this browser, whether or not the server has reported it yet. */
  calling: boolean;
  /** The conversation this browser's call belongs to. */
  live: string | undefined;
  /** The conversation the person reads. */
  viewed: string | undefined;
  muted: boolean;
  /** The sound is off. The microphone is separate. */
  soundOff: boolean;
  state: CallState;
}

/** What the server reports about the call, however it was started. */
export interface DockReading {
  call: DisplayedCall | null;
  stale: boolean;
  ending: boolean;
}

type AudioHealth = 'ok' | 'paused' | 'failed';

export interface DockModel {
  call: DisplayedCall | null;
  /** The conversation the call belongs to. */
  conversationId: string | undefined;
  /** The call runs in a conversation other than the one in view. */
  elsewhere: boolean;
  /** This browser holds the call, so it can mute and hear it. */
  local: boolean;
  /** Only a live call offers the microphone and the sound key. A broken audio path offers the resume key. */
  phase: 'connecting' | 'live' | 'limited' | 'remote';
  ending: boolean;
  label: string;
  /** What the person turned off. The keys show it, so only a screen reader is told. */
  note: string | undefined;
  warn: boolean;
  /** The label says only what a pressed key already shows, so it is not drawn. */
  quiet: boolean;
  speaking: boolean;
  muted: boolean;
  soundOff: boolean;
  audio: AudioHealth;
  /** The microphone key works. A microphone that the system took cannot be muted. */
  canMute: boolean;
  canEnd: boolean;
}

const audioNotice: Record<Exclude<AudioHealth, 'ok'>, string> = {
  paused: 'Audio paused. Tap to resume your call.',
  failed: 'Audio could not resume. Check microphone access and try again.',
};

function audioHealth(local: boolean, state: CallState): AudioHealth {
  if (!local || !state.audioInterrupted) return 'ok';
  return state.status === 'audio_resume_failed' ? 'failed' : 'paused';
}

function phaseOf({ calling, state }: DockInput, local: boolean): DockModel['phase'] {
  if (!local) return 'remote';
  if (state.phase === 'starting') return 'connecting';
  const settled = state.phase === 'active' && state.status !== 'reconnecting';
  return settled && calling ? 'live' : 'limited';
}

function restoring({ state }: DockInput, local: boolean) {
  return local && (state.phase === 'reconnecting' || state.status === 'reconnecting');
}

/** What the person turned off: the microphone, the sound, or both. */
function offNotes({ muted, soundOff }: Pick<DockModel, 'muted' | 'soundOff'>): string[] {
  return [muted && 'Microphone muted', soundOff && 'Sound off'].filter(Boolean) as string[];
}

function describe(
  model: Omit<DockModel, 'label' | 'note' | 'warn' | 'quiet' | 'canMute'>,
  input: DockInput,
  reading: DockReading,
  local: boolean,
): Pick<DockModel, 'label' | 'note' | 'warn'> & { quiet?: boolean } {
  const { call, phase, ending, audio, speaking } = model;
  const note = offNotes(model).join(', ') || undefined;
  // A warning about the connection outranks the plain statement about the call.
  const plain = callLabel(input.state) === callLabel({ phase: 'active', status: '' });
  if (ending) return { label: 'Ending call', note: undefined, warn: false };
  if (!local)
    return {
      label: !call || reading.stale ? 'Call status unavailable' : displayedCallLabel[call.state],
      note: undefined,
      warn: reading.stale || call?.state === 'disconnected',
    };
  if (audio !== 'ok') return { label: audioNotice[audio], note, warn: true };
  if (speaking && plain) return { label: 'Assistant speaking', note, warn: false };
  if (phase === 'live' && note && plain)
    return { label: note, note: undefined, warn: false, quiet: true };
  return { label: callLabel(input.state), note, warn: restoring(input, local) };
}

/** A microphone that the system took cannot be muted, so its key does not look live. */
function canMute(phase: DockModel['phase'], { muted, audio }: Pick<DockModel, 'muted' | 'audio'>) {
  return phase === 'live' && (muted || audio === 'ok');
}

/** One description of the call for the dock. It covers a call here, behind another view and elsewhere. */
export function dockState(input: DockInput, reading: DockReading): DockModel | null {
  const { calling, live, viewed, state } = input;
  const { call } = reading;
  const local = calling && (!call || call.conversationId === live);
  if (!local && !call) return null;
  const conversationId = local ? live : call?.conversationId;
  const phase = phaseOf(input, local);
  const model = {
    call,
    conversationId,
    elsewhere: conversationId !== undefined && conversationId !== viewed && phase !== 'connecting',
    local,
    phase,
    ending: reading.ending || (local && state.phase === 'ending'),
    audio: audioHealth(local, state),
    speaking: phase === 'live' && state.playing === true,
    muted: input.muted,
    soundOff: input.soundOff,
    canEnd: false,
  };
  return {
    ...model,
    canMute: canMute(phase, model),
    canEnd: !model.ending && (local || (call !== null && !reading.stale)),
    quiet: false,
    ...describe(model, input, reading, local),
  };
}

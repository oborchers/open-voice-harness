import type { AudioContext, AudioWelcome } from '@ovh/core/contracts';

export type Phase =
  'idle' | 'starting' | 'active' | 'reconnecting' | 'standby' | 'waking' | 'ending';
export interface CallState {
  phase: Phase;
  status: string;
  message?: string;
  idleWarning?: string;
  providerWarning?: string;
  context?: AudioContext;
  muted?: boolean;
  /** The person turned the sound off. The microphone is separate. */
  soundOff?: boolean;
  /** Provider audio is coming out of this device. */
  playing?: boolean;
  audioInterrupted?: boolean;
}
/** How long a call may stay in the connecting phase before the page gives up on it. */
export const callConnectLimitMs = 20_000;
const phaseLabels: Record<Phase, string> = {
  idle: '',
  starting: 'Connecting',
  active: 'Listening',
  reconnecting: 'Restoring connection',
  standby: 'Standing by. Speak to continue',
  waking: 'Waking up',
  ending: 'Ending',
};
const notices: Record<string, string> = {
  silence_timeout: 'Conversation ended after a long silence. Start again to continue.',
  call_ended: 'The call was ended on the server.',
  resume_expired: 'The call ended. Start a new call to continue.',
  resume_unavailable: 'The previous connection could not be restored. Start a call to continue.',
  client_outdated: 'Browser client outdated. Reload this page before starting again.',
  instructions_too_long: 'Live instructions exceed the startup budget. Run ovh doctor for details.',
  provider_ended: 'The voice provider ended the conversation.',
  provider_expired: 'The voice provider’s time limit was reached.',
  provider_unavailable:
    'The voice provider refused the connection. Check Settings > API keys or choose another voice in Settings > Models. Then resume this conversation.',
  lost: 'The connection was lost. Start again to continue.',
  error: 'The conversation could not continue. Check microphone access and start again.',
  setup_required:
    'Voice setup is required. Reload this page to open setup, then check your voice settings and API key.',
  microphone_blocked: 'Microphone access is blocked. Allow it in your browser, then try again.',
  microphone_missing: 'No microphone was found. Connect a microphone, then try again.',
  audio_start_failed: 'Audio could not start. Check microphone access and try again.',
  audio_close_failed: 'Audio could not be closed. Reload this page.',
  taken_over: 'This conversation continued on another device.',
  conversation_changed: 'Another conversation was selected, so this call ended.',
  limit: 'The session limit was reached.',
  time_limit: 'The call time limit was reached.',
  cost_limit: 'The Live cost limit was reached.',
  provider_limit: 'The provider limit was reached.',
  wake_limit: 'The wake limit was reached.',
};
const activeNotices: Record<string, string> = {
  restoring_conversation: 'Restoring conversation',
  playback_replay_gap: 'Some audio could not be replayed after reconnecting.',
  playback_latency_fault: 'Playback is lagging',
  message_wake_unsupported: 'A message cannot wake this conversation',
  suspended: 'Audio is paused by the browser',
  interrupted: 'Audio is interrupted',
  audio_close_failed: 'Audio could not be closed. Reload this page.',
};
export function inCall(phase: Phase): boolean {
  return phase !== 'idle';
}
export function callLabel({ phase, status }: CallState): string {
  return phase === 'reconnecting' || status === 'reconnecting'
    ? phaseLabels.reconnecting
    : (activeNotices[status] ?? phaseLabels[phase]);
}
/** Why the last call ended, if that needs saying. */
export function endNotice({ phase, status, message }: CallState): string | undefined {
  return phase === 'idle' ? (message ?? notices[status]) : undefined;
}

export function limitLine(reason: string, welcome: AudioWelcome | undefined) {
  const keys: { [key: string]: string } = {
    limit: 'session_limit',
    cost_limit: 'cost_limit',
    provider_limit: 'provider_limit',
    wake_limit: 'wake_limit',
  };
  const key = keys[reason];
  return key ? welcome?.strings[key] : undefined;
}

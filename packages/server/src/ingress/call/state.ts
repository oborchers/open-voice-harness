import type { Store } from '@ovh/core';
import type {
  HearingCapture,
  AttentionSignal,
  ClientLease,
  Digest,
  LiveAdapter,
  LiveConnect,
  RuntimeConfig,
  ResolvedLive,
  Scheduler,
  Session,
  SessionId,
} from '@ovh/core/contracts';
import type { AudioChannel } from '../audio-channel';
import type { AwayDeadline } from '../away-deadline';
import type { CallGuard } from '../call-guard';
import type { ConversationSummaryWorker } from '../conversation-summary';
import type { ProviderRecovery } from '../provider-recovery';
import type { RecoveryBuffer } from '../recovery-buffer';
import type { VoiceReadyWaiters } from '../relay-output';
import type { RtcRelay } from '../rtc-relay';
import type { TurnPlayback } from '../turn-playback';
import type { VoiceIdle } from '../voice-idle';
import type { VoiceLimits, LiveSpend } from '../voice-limits';
import type { VoiceRefresh } from '../voice-refresh';
import type { WorkSignal, WorkingSoundSetting } from '../work-signal';

export interface RelayOptions {
  store: Store;
  hearingCapture?: HearingCapture | undefined;
  sessionId: SessionId;
  live: LiveAdapter;
  lease: ClientLease;
  profile: RuntimeConfig['profile'];
  resolved: ResolvedLive;
  spend?: LiveSpend | undefined;
  earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  workingSound?: WorkingSoundSetting | undefined;
  input: () => LiveConnect;
  scheduler: Scheduler;
  digest: Digest;
  recordingProfile?: () => string;
  token: () => string;
  attention?: AttentionSignal;
  summary?: ConversationSummaryWorker | undefined;
  endSession?: () => void;
  expireVoiceMessages?: () => void;
  callState?: (active: boolean) => void;
  callLifecycle?: { startCall(): void; finishCall?(): void };
  backgroundWork?: () => boolean;
  watchServers?: ServerWatch | undefined;
}

/** Reports each unreachable MCP server that answers again. Returns the unsubscribe. */
export type ServerWatch = (returned: (server: string) => void) => () => void;

/** One live state object for the coordinator and its synchronous call handlers. */
export class CallState {
  session!: Session;
  started = false;
  active = false;
  ready = false;
  renewingTransport = false;
  stopped = false;
  claimed = false;
  awayAt: number | undefined;
  awayProviderGen: number | undefined;
  pendingLine: string | undefined;
  gap = 0;
}

export interface CallRuntime {
  readonly options: RelayOptions;
  readonly state: CallState;
  readonly channel: AudioChannel;
  readonly idle: VoiceIdle;
  readonly context: VoiceRefresh;
  readonly buffer: RecoveryBuffer;
  readonly readyWaiters: VoiceReadyWaiters;
  readonly limits: VoiceLimits;
  readonly guard: CallGuard;
  readonly recovery: ProviderRecovery;
  readonly away: AwayDeadline;
  readonly rtc: RtcRelay;
  readonly turnPlayback: TurnPlayback;
  readonly work: WorkSignal;
  signal(reason: string, message?: string): void;
  interrupt(reason?: 'speech' | 'manual' | 'device', confirmedSpeech?: boolean): void;
  limit(reason?: string): void;
}

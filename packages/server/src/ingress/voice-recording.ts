import { internalEnvelope, noticeIsCurrent } from '@ovh/core';
import type { LiveRecordingCheckpoint, Store } from '@ovh/core';
import type {
  Digest,
  ExternalEnvelope,
  LiveAdapter,
  LiveConnect,
  LiveRecording,
  LiveRecordingHistory,
  ResolvedLive,
  RuntimeConfig,
  SessionId,
  TranscriptEntry,
} from '@ovh/core/contracts';
import { restoration } from './summary-context';
import { connectionContext } from './voice-context';

interface ConnectionContext {
  store: Store;
  sessionId: SessionId;
  digest: Digest;
  recordingProfile?: () => string;
  resolved: ResolvedLive;
  profile: RuntimeConfig['profile'];
  live: LiveAdapter;
  input(timeZone?: string): LiveConnect;
}
type Gap = LiveRecordingCheckpoint['missing'][number];
type VoiceInput = LiveConnect & { stateBrief: ExternalEnvelope };

export function connectVoiceProvider(
  context: ConnectionContext,
  providerGen: number,
  allowFork: boolean,
  callbacks: {
    current(): boolean;
    waiting(): void;
    failed(error: unknown): void;
    callId?: string | undefined;
    timeZone?: string | undefined;
  },
): void {
  const { store, resolved, profile, live, sessionId } = context;
  const policy = resolved.recording;
  const start = (source?: LiveRecordingCheckpoint) => {
    if (!callbacks.current()) return;
    try {
      store.recordEvent(sessionId, 'call.startup', { phase: 'context_preparing' });
      const input = {
        ...context.input(callbacks.timeZone),
        ...resolved.detection,
        providerGen,
        ...(profile.idle ? { idle: profile.idle } : {}),
        stateBrief: connectionState(store, sessionId, providerGen),
        ...restoration(store, sessionId, profile),
      };
      const fork = input.instructionOverflow ? undefined : source;
      const recording = policy
        ? recordingConnection(context, input, policy, {
            source: fork,
            profile: context.recordingProfile?.() ?? input.instructions,
          })
        : undefined;
      store.recordEvent(sessionId, 'call.startup', { phase: 'context_prepared' });
      openVoiceUsage(context, input, callbacks.callId);
      live.connect(input, recording);
    } catch (error) {
      callbacks.failed(error);
    }
  };
  const source = policy && allowFork ? store.conversations.recording(sessionId) : undefined;
  if (source instanceof Promise) {
    callbacks.waiting();
    void source.then(start);
  } else start(source);
}

/**
 * The brief carries the shown text, so it is not injected again for this connection. The versions
 * it carries are read once the connection is ready, also when another text is on screen by then.
 */
function connectionState(store: Store, id: SessionId, providerGen: number): ExternalEnvelope {
  const shown = store.artifacts.current(id);
  if (shown) store.voice.artifactInContext(shown.id, shown.data.revision, providerGen);
  const { content, refs } = connectionContext(store, id);
  store.voice.holdBrief(id, providerGen, refs);
  return content;
}

function openVoiceUsage(
  { store, sessionId, resolved, profile }: ConnectionContext,
  input: LiveConnect,
  callId: string | undefined,
) {
  const { billing } = resolved;
  const profileRate =
    billing?.usageUsdPerMinute === undefined ? undefined : profile.report?.liveUsdPerMinute;
  if (!billing || billing.unit === 'none') return;
  const route = billing.credentialed
    ? ({ payer: 'operator', executionRoute: 'direct_model_api' } as const)
    : ({ payer: 'unknown', executionRoute: 'unknown' } as const);
  store.usage.openVoice(
    {
      source: 'voice',
      ...route,
      sessionId,
      providerGen: input.providerGen,
      provider: billing.adapter,
      ...(input.model ? { model: input.model } : {}),
      ...(callId ? { reference: callId } : {}),
      ...recordedPrice(billing, profileRate),
    },
    profileRate === null ? null : (profileRate ?? billing.usageUsdPerMinute ?? null),
  );
}

function recordedPrice(
  billing: NonNullable<ResolvedLive['billing']>,
  profileRate: number | null | undefined,
) {
  if (typeof profileRate === 'number')
    return { priceSource: `Configured rate (${profileRate} USD per active minute)` };
  if (!billing.priceVersion || profileRate === null) return {};
  return {
    priceVersion: billing.priceVersion,
    priceSource: billing.priceSource ?? 'Adapter pricing',
  };
}

function recordingConnection(
  context: ConnectionContext,
  input: VoiceInput,
  policy: NonNullable<ResolvedLive['recording']>,
  recording: { source: LiveRecordingCheckpoint | undefined; profile: string },
): LiveRecording {
  const { store, sessionId } = context;
  let { source } = recording;
  const { inherited: settings, overrides } = policy.configuration(input);
  const now = store.voice.now();
  const signature = context.digest.hash(
    JSON.stringify({
      profile: recording.profile,
      historyFormat: 4,
      inactiveNotices: inactiveNoticeIds(store, sessionId, now),
      settings,
    }),
  );
  const entries = store.modelHistory.voiceHistory(sessionId);
  const through = entries.at(-1)?.sequence ?? 0;
  if (
    source?.signature !== signature ||
    now - source.finalizedAt >= policy.maxAgeMs ||
    source.overrides.some((key) => !overrides.includes(key))
  )
    source = undefined;
  const gaps = new Map(source?.missing.map((gap) => [gap.sequence, gap]));
  if (source)
    for (const { sequence } of entries)
      if (sequence > source.through) gaps.set(sequence, { sequence });
  const continuation = source ? continuationContext(input, entries, gaps, context) : undefined;
  const confirmed = new Set<string>();
  let complete: LiveRecording['finished'] | undefined;
  return {
    ...(source && continuation
      ? { source: { id: source.id, context: continuation, contextTokens: source.contextTokens } }
      : {}),
    started(id, forked, admitted) {
      const finish = store.conversations.beginRecording(sessionId);
      const previous = forked ? gaps : startupGaps(entries, admitted);
      complete = (result, contextTokens) =>
        finish(
          result
            ? () => {
                // A fork can inherit an unacknowledged quote even if local replay omits it.
                if (store.modelHistory.hasUnconfirmedCallQuote(sessionId, input.providerGen))
                  return;
                const history = store.modelHistory.voiceHistory(sessionId);
                const appended = continuation !== undefined && confirmed.has(continuation.id);
                return {
                  id,
                  signature,
                  overrides,
                  contextTokens,
                  through: history.at(-1)?.sequence ?? 0,
                  missing: history.flatMap((entry) => {
                    if (recordedEntry(entry, input.providerGen, confirmed)) return [];
                    if (entry.sequence > through) return [{ sequence: entry.sequence }];
                    const gap = previous.get(entry.sequence);
                    return gap && !appended ? [gap] : [];
                  }),
                  finalizedAt: store.voice.now(),
                };
              }
            : undefined,
        );
    },
    unavailable: () => store.conversations.discardRecording(sessionId),
    acknowledged: (id) => {
      confirmed.add(id);
    },
    finished: (finalized, contextTokens) => complete?.(finalized, contextTokens),
  };
}

// Reconstruct from the journal when a saved recording can carry newly invalid quotes.
function inactiveNoticeIds(store: Store, sessionId: SessionId, now: number) {
  return store
    .messages(sessionId)
    .filter((message) => !noticeIsCurrent(message, now))
    .map(({ id }) => id);
}

function startupGaps(
  entries: TranscriptEntry[],
  admitted?: LiveRecordingHistory,
): Map<number, Gap> {
  const gaps = new Map<number, Gap>();
  if (!admitted) return gaps;
  let group = admitted.suffixLengths.length;
  let role: TranscriptEntry['role'] | undefined,
    remaining = 0;
  // The startup builder groups adjacent roles and may retain only the end of one group.
  for (const { sequence, text, role: current } of entries.slice().reverse()) {
    if (current === 'agent') {
      if (!admitted.agentResults) gaps.set(sequence, { sequence });
      continue;
    }
    if (current !== role) {
      role = current;
      remaining = admitted.suffixLengths[--group]!;
    }
    const prefix = text.length - remaining;
    if (prefix > 0) gaps.set(sequence, { sequence, prefix });
    remaining = Math.max(0, -prefix);
  }
  return gaps;
}

function recordedEntry(entry: TranscriptEntry, generation: number, confirmed: Set<string>) {
  return (
    (entry.origin === 'voice' && entry.providerGen === generation) ||
    (entry.typedMessageId !== undefined &&
      (entry.role === 'assistant'
        ? confirmed.has(`${entry.typedMessageId}_answer`)
        : confirmed.has(entry.typedMessageId) ||
          confirmed.has(`${entry.typedMessageId}_voice`) ||
          confirmed.has(`${entry.typedMessageId}_request`))) ||
    (entry.messageId !== undefined && confirmed.has(entry.messageId))
  );
}

function continuationContext(
  input: VoiceInput,
  entries: TranscriptEntry[],
  gaps: Map<number, Gap>,
  { store, sessionId }: ConnectionContext,
): ExternalEnvelope {
  return internalEnvelope({
    id: `fork_history_${input.providerGen}`,
    time: input.stateBrief.time,
    text: JSON.stringify({
      current_state: input.stateBrief.text,
      saved_history: entries.flatMap(({ sequence, role, text, taskId, attachments, messageId }) => {
        const gap = gaps.get(sequence);
        if (!gap) return [];
        const backChannel = role === 'agent' && messageId;
        const external = backChannel
          ? store.modelHistory.historyMessage(sessionId, messageId, text, 'restored')
          : undefined;
        if (backChannel && !external) return [];
        return [
          external
            ? { role, external }
            : { role, text: text.slice(0, gap.prefix), taskId, attachments },
        ];
      }),
    }),
  });
}

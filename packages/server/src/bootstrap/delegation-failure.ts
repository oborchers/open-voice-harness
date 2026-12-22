import { externalEnvelope, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { LiveAdapter, RuntimeConfig, SessionId } from '@ovh/core/contracts';

/** The last thing the caller said, which the failed delegation was working on. */
function openRequest(store: Store, sessionId: SessionId): string {
  const parts: string[] = [];
  for (const entry of store.modelHistory.voiceHistory(sessionId).slice().reverse()) {
    if (entry.role === 'user') parts.unshift(entry.text);
    else if (parts.length) break;
  }
  return parts.join('');
}

/** Tells the voice model which request stayed open, so it never claims a result. */
export function announceDelegationFailure(options: {
  store: Store;
  sessionId: SessionId;
  live: LiveAdapter;
  profile: RuntimeConfig['profile'];
  now: string;
}): void {
  const { store, sessionId, live, profile, now } = options;
  live.inject(
    externalEnvelope(store, sessionId, {
      id: `delegation-failed:${now}`,
      source: 'delegation',
      kind: 'tool_result',
      time: now,
      text: JSON.stringify({
        status: 'failed',
        reason: 'model_rate_limit',
        openRequest: openRequest(store, sessionId),
      }),
    }),
    'silent',
  );
  const suffix = /^de(?:-|$)/i.test(profile.language ?? '') ? '_de' : '';
  const line = profile.strings['delegation_rate_limited' + suffix];
  if (line) live.inject(profileText(line), 'spoken');
}

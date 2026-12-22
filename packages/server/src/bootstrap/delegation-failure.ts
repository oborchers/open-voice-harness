import { externalEnvelope, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { LiveAdapter, RuntimeConfig, SessionId } from '@ovh/core/contracts';

/** The last thing the caller said before this moment. */
function lastRequest(store: Store, sessionId: SessionId): string {
  const parts: string[] = [];
  for (const entry of store.modelHistory.voiceHistory(sessionId).slice().reverse()) {
    if (entry.role === 'user') parts.unshift(entry.text);
    else if (parts.length) break;
  }
  return parts.join('');
}

/** Tells the voice model which request stayed open, so it never claims a result. */
export class DelegationFailures {
  /** What the caller had asked when each delegation first appeared. */
  private readonly requests = new Map<string, string>();
  constructor(
    private readonly ports: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
    },
  ) {}

  seen(delegationId: string): void {
    if (this.requests.has(delegationId)) return;
    const { store, sessionId } = this.ports;
    this.requests.set(delegationId, lastRequest(store, sessionId));
  }

  /** A new provider session knows none of the earlier delegations. */
  reset(): void {
    this.requests.clear();
  }

  failed(delegationId: string, profile: RuntimeConfig['profile'], now: string): void {
    const { store, sessionId, live } = this.ports;
    live.inject(
      externalEnvelope(store, sessionId, {
        id: `delegation-failed:${delegationId}:${now}`,
        source: 'delegation',
        kind: 'tool_result',
        time: now,
        text: JSON.stringify({
          status: 'failed',
          reason: 'model_rate_limit',
          openRequest: this.requests.get(delegationId) ?? lastRequest(store, sessionId),
        }),
      }),
      'silent',
    );
    const suffix = /^de(?:-|$)/i.test(profile.language ?? '') ? '_de' : '';
    const line = profile.strings['delegation_rate_limited' + suffix];
    if (line) live.inject(profileText(line), 'spoken');
  }
}

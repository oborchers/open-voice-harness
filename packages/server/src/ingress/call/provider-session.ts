import type { ProviderCloseReason } from '@ovh/core/contracts';
import {
  recordProviderClose,
  recordProviderOpened,
  reserveProvider,
  providerStartFailure,
} from '../relay-output';
import { connectVoiceProvider } from '../voice-recording';
import type { CallRuntime } from './state';

export function openProvider(
  call: CallRuntime,
  update: boolean,
  before?: () => void,
  idleWake = false,
): void {
  closeProvider(call, 'renewal');
  if (!call.options.lease.current) {
    call.options.callState?.(false);
    return;
  }
  call.buffer.clear();
  const remaining = call.limits.remaining();
  if (remaining <= 0) return call.limit();
  if (!call.limits.available()) return call.limit('cost_limit');
  const recovery = call.options.profile.recovery;
  const delay = call.options.store.voice.connectionDelay(
    call.state.session.id,
    (recovery?.renewalMinSeconds ?? 0) * 1000,
  );
  if (delay > 0) {
    call.recovery.delay(delay, () => openProvider(call, update, before, idleWake));
    return;
  }
  if (!reserveProvider(call.options.store, call.state.session.id, call.options.profile, idleWake)) {
    call.limit(idleWake ? 'wake_limit' : 'provider_limit');
    return;
  }
  call.turnPlayback.reset();
  call.guard.providerOpening();
  call.state.session = call.options.store.connect(call.state.session.id, 'provider', 'audio');
  call.state.active = true;
  recordProviderOpened(call.options, call.state.session.id);
  call.limits.open(remaining);
  if (update) {
    call.signal('reconnecting');
    call.state.session = call.options.store.connect(call.state.session.id, 'playback');
    call.signal('provider_generation');
  }
  before?.();
  const providerGen = call.state.session.providerGen;
  connectVoiceProvider(call.options, providerGen, !update && !idleWake, {
    current: () => call.state.active && call.state.session.providerGen === providerGen,
    waiting: () => call.signal('restoring_conversation'),
    callId: call.guard.id,
    failed: (error) => {
      const [failure, details] = providerStartFailure(call.options, call.state.session, error);
      call.recovery.failure(failure, 'provider.connect', details);
    },
  });
}

export function prepareRetry(call: CallRuntime): boolean {
  call.continuation.lost();
  closeProvider(call, 'error');
  if (call.state.stopped || !call.options.lease.current) return false;
  call.signal('reconnecting');
  return true;
}

export function closeProvider(call: CallRuntime, reason: ProviderCloseReason): void {
  call.limits.close();
  call.context.close();
  call.recovery.close();
  const active = call.state.active;
  call.state.active = false;
  call.state.ready = false;
  call.state.renewingTransport = false;
  call.idle.providerClosed();
  if (active) {
    call.options.live.activity?.(false);
    recordProviderClose(call.options.store, call.state.session, reason);
    call.options.live.close(reason);
  }
}

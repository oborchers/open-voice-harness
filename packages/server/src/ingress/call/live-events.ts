import type { LiveEvent } from '@ovh/core/contracts';
import {
  recordInactiveProviderEvent,
  recordLiveEvent,
  rememberTranscript,
  providerFailure,
  recordToolDelivery,
} from '../relay-output';
import { closeProvider, openProvider } from './provider-session';
import type { CallRuntime } from './state';

export function event(call: CallRuntime, event: LiveEvent): void {
  // Also of a replaced session and after the call, and nothing else of the call reacts to it.
  if (event.type === 'toolResultDelivery')
    return recordToolDelivery(call.options.store, call.state.session.id, event);
  if (event.type === 'rtc.command') return forwardCommand(call, event);
  if (event.providerGen !== call.state.session.providerGen) return;
  if (!call.state.active) {
    if (event.type === 'rtc.close_requested') call.channel.send(JSON.stringify(event));
    recordInactiveProviderEvent(call.options.store, call.state.session.id, event);
    return;
  }
  call.idle.deliveryEvent(event);
  if (!recordLiveEvent(call.options.store, call.state.session.id, event)) return;
  if (
    event.type === 'rtc.disconnected' &&
    !call.recovery.allow('live.rtc.disconnected', 'transport_lost', 'control')
  )
    return;
  relayEvent(call, event);
}

/** Traffic of the forwarded data channel is transport, not something that happened in the call. */
function forwardCommand(
  call: CallRuntime,
  command: Extract<LiveEvent, { type: 'rtc.command' }>,
): void {
  const offered =
    command.providerGen === call.state.session.providerGen &&
    call.channel.send(JSON.stringify(command));
  if (!command.toolResult) return;
  recordToolDelivery(call.options.store, call.state.session.id, {
    type: 'toolResultDelivery',
    ...command.toolResult,
    outcome: offered ? 'offered' : 'dropped',
  });
}

function relayEvent(call: CallRuntime, event: LiveEvent): void {
  call.rtc.event(event);
  if (event.type === 'transcript') {
    rememberTranscript(call.options.store, call.state.session.id, event);
    call.options.summary?.refresh(event.role === 'user' && Boolean(event.text.trim()));
    call.idle.activity();
  }
  call.continuation.event(event);
  call.guard.observe(event);
  call.limits.usage(event);
  if (event.type === 'error' && event.code === 'fork_start_failed')
    return call.recovery.allow('live.error', event.code) ? openProvider(call, true) : undefined;
  if (event.type === 'sessionLimit') return call.limit(event.reason);
  if (event.type === 'voiceReplaced') return voiceReplaced(call, event);
  if (event.type === 'outputInterrupted') {
    call.state.session = call.options.store.connect(call.state.session.id, 'playback');
    call.interrupt();
    call.signal('provider_generation');
  }
  // The disappearing browser ends direct media. Without a browser the call waits for one, at no
  // provider cost. A returning browser negotiates a new provider peer.
  if (lostAbsentBrowser(call, event)) return closeProvider(call, 'client_away');
  const failure = providerFailure(event);
  if (failure)
    return call.recovery.failure(failure, `live.${event.type}`, rejectionDetail(call, event));
  call.channel.sendLive(event);
  call.context.event(event);
  if (event.type === 'paused') call.idle.observed('standby');
  if (event.type === 'resumed') call.idle.observed('active');
  if (event.type === 'ready') providerReady(call, event);
}

function voiceReplaced(
  call: CallRuntime,
  { voice, replaced }: Extract<LiveEvent, { type: 'voiceReplaced' }>,
): void {
  const { strings, language } = call.options.profile;
  const text = strings[`voice_replaced_${language?.split('-')[0]}`] ?? strings['voice_replaced']!;
  call.signal('voice_replaced', text.replace('{replaced}', replaced).replace('{voice}', voice));
}

function lostAbsentBrowser(call: CallRuntime, event: LiveEvent): boolean {
  return event.type === 'closed' && event.reason === 'remote_hangup' && !call.options.lease.current;
}

function rejectionDetail(call: CallRuntime, event: LiveEvent): string | undefined {
  if (event.type !== 'error' || event.code !== 'provider_rejected') return;
  return call.options.resolved.rejectionMessage;
}

function providerReady(call: CallRuntime, event: Extract<LiveEvent, { type: 'ready' }>): void {
  call.state.ready = true;
  call.guard.providerReady();
  call.readyWaiters.settle(true);
  call.recovery.ready(event.expiresAt);
  call.idle.ready();
  call.context.start();
  call.continuation.askWhenHeard();
}

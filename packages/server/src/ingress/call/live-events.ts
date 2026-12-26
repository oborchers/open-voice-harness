import type { LiveEvent } from '@ovh/core/contracts';
import {
  audiblePacket,
  outputPacket,
  recordInactiveProviderEvent,
  recordLiveEvent,
  recordOutput,
  rememberTranscript,
  providerFailure,
} from '../relay-output';
import { closeProvider, openProvider } from './provider-session';
import type { CallRuntime } from './state';

export function event(call: CallRuntime, event: LiveEvent): void {
  if (event.providerGen !== call.state.session.providerGen) return;
  // Traffic of the forwarded data channel is transport, not something that happened in the call.
  if (event.type === 'rtc.command') {
    call.channel.send(JSON.stringify(event));
    return;
  }
  if (!call.state.active) {
    if (event.type === 'rtc.close_requested') call.channel.send(JSON.stringify(event));
    recordInactiveProviderEvent(call.options.store, call.state.session.id, event);
    return;
  }
  if (event.type === 'audio') {
    call.idle.deliveryEvent(event);
    output(call, event);
    return;
  }
  call.idle.deliveryEvent(event);
  const { store, resolved } = call.options;
  if (!recordLiveEvent(store, call.state.session.id, event, resolved.transport)) return;
  if (
    event.type === 'rtc.disconnected' &&
    !call.recovery.allow('live.rtc.disconnected', 'transport_lost', 'control')
  )
    return;
  relayEvent(call, event);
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
  call.turnPlayback.event(event);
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
  call.state.pendingLine = call.context.reentry(call.state.pendingLine, call.state.gap);
}

function output(call: CallRuntime, event: Extract<LiveEvent, { type: 'audio' }>): void {
  const packet = outputPacket(
    event,
    call.state.session,
    call.options.store.voice.now(),
    call.options,
  );
  if (audiblePacket(packet, call.options.profile.player?.outputSilenceRms ?? 0.001))
    call.idle.output();
  recordOutput(call.options.store, call.state.session, packet);
  call.turnPlayback.audio(call.state.session);
  call.buffer.append(packet);
  call.channel.packet(packet, call.state.session);
}

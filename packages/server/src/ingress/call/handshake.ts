import type { Store } from '@ovh/core';
import type { AudioControl, ClientLink } from '@ovh/core/contracts';
import { explicitCallStart } from '../audio-channel';
import { canReplay, recordReplayGap, welcomeFrame } from '../relay-output';
import { closeProvider, openProvider } from './provider-session';
import type { CallRuntime } from './state';

export function hello(
  call: CallRuntime,
  control: Extract<AudioControl, { type: 'hello' }>,
  link: ClientLink,
): void {
  const expected = call.channel.expected(link);
  if (expected === undefined) return;
  if (
    call.options.live.negotiate &&
    !control.capabilities?.some((capability) => capability === 'rtc')
  ) {
    call.channel.reject(link, 'client_outdated');
    return;
  }
  const token = call.options.token();
  const newStart = explicitCallStart(control) && !call.state.claimed;
  const claim = call.channel.claimVoice(
    link,
    expected,
    { ...control, token, callId: call.options.token(), newStart },
    call.options.digest,
  );
  if (!claim) return;
  if (newStart) call.recovery.reset();
  if (!call.state.claimed) call.options.callLifecycle?.startCall();
  if (call.state.claimed && !claim.resumed) {
    call.options.store.voice.detached(call.state.session.id);
    call.options.expireVoiceMessages?.();
  }
  call.options.callState?.(true);
  resumeClient(call, { ...control, newStart }, link, claim, token);
}

function resumeClient(
  call: CallRuntime,
  control: Extract<AudioControl, { type: 'hello' }>,
  link: ClientLink,
  claim: ReturnType<Store['claimVoice']>,
  token: string,
): void {
  if (!call.state.claimed) call.options.summary?.start(true);
  call.guard.claim(link, claim.resumed);
  call.state.claimed = true;
  call.state.gap = claim.gap;
  call.channel.claim(link, call.state.session, explicitCallStart(control));
  call.options.store.voice.attached(call.state.session.id);
  call.state.session = claim.session;
  call.state.stopped = false;
  call.state.started = true;
  const idleClosed = call.idle.power === 'closed';
  // Before the idle state starts over. The server often learns of a drop only from this hello.
  if (claim.resumed) call.continuation.lost(claim.gap);
  else call.continuation.reset();
  call.idle.start();
  call.away.clear();
  const replay =
    call.state.active &&
    canReplay(claim, call.state.session.providerGen, call.state.awayProviderGen);
  // Only relayed PCM can be replayed or missed. Direct media is continued by the model instead.
  const gap =
    !call.options.live.negotiate &&
    claim.resumed &&
    (!replay || !call.buffer.covers(control.lastPlayed));
  prepareReplay(call, claim.gap, replay, gap);
  call.state.awayAt = undefined;
  const welcome = () => {
    call.channel.send(
      JSON.stringify(welcomeFrame(call.state.session, call.options, token, claim.resumed)),
    );
    if (gap) call.signal('playback_replay_gap');
  };
  if (replaceClientProvider(call, claim.resumed, idleClosed, welcome)) return call.work.attach();
  welcome();
  call.work.attach();
  call.channel.replayContext(call.state.session.providerGen);
  if (call.state.ready) {
    call.channel.send(
      JSON.stringify({ type: 'ready', providerGen: call.state.session.providerGen }),
    );
    if (replay && !call.options.live.negotiate)
      call.channel.packets(call.buffer.replay(control.lastPlayed), call.state.session);
    call.state.pendingLine = call.context.reentry(call.state.pendingLine, claim.gap);
  }
}

function replaceClientProvider(
  call: CallRuntime,
  resumed: boolean,
  idleClosed: boolean,
  welcome: () => void,
): boolean {
  // A replacement browser cannot resume the previous peer's direct media session.
  if (call.options.live.negotiate && call.state.active) closeProvider(call, 'client_replaced');
  if (call.state.active) return false;
  if (!resumed || idleClosed || call.recovery.allow('client.resume', 'transport_lost', 'control'))
    openProvider(call, false, welcome, idleClosed);
  return true;
}

function prepareReplay(call: CallRuntime, gapMs: number, replay: boolean, gap: boolean): void {
  if (!replay) {
    call.interrupt();
    call.state.session = call.options.store.connect(call.state.session.id, 'playback');
  }
  call.state.pendingLine = gap
    ? recordReplayGap(call.options, call.state.session.id, gapMs, replay)
    : undefined;
}

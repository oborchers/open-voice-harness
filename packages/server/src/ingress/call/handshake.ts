import type { Store } from '@ovh/core';
import type { AudioControl, ClientLink } from '@ovh/core/contracts';
import { explicitCallStart } from '../audio-channel';
import { welcomeFrame } from '../relay-output';
import { closeProvider, openProvider } from './provider-session';
import type { CallRuntime } from './state';

export function hello(
  call: CallRuntime,
  control: Extract<AudioControl, { type: 'hello' }>,
  link: ClientLink,
): void {
  const expected = call.channel.expected(link);
  if (expected === undefined) return;
  if (!control.capabilities?.some((capability) => capability === 'rtc')) {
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
  call.channel.claim(link, call.state.session, explicitCallStart(control));
  call.options.store.voice.attached(call.state.session.id);
  call.state.session = claim.session;
  call.state.stopped = false;
  call.state.started = true;
  const idleClosed = call.idle.power === 'closed';
  // Before the idle state starts over. The server often learns of a drop only from this hello.
  if (claim.resumed) call.continuation.lost(claim.gap);
  else call.continuation.reset();
  // A provider that ran through the whole disconnect keeps its playback epoch.
  const { providerGen } = call.state.session;
  const uninterrupted =
    call.state.active &&
    claim.resumed &&
    (call.state.awayProviderGen ?? providerGen) === providerGen;
  // A browser that says hello cannot resume the previous peer's direct media session. It closes
  // before the idle state starts over, so that nothing waiting goes to it.
  if (call.state.active) closeProvider(call, 'client_replaced');
  call.idle.start();
  call.away.clear();
  if (!uninterrupted) {
    call.interrupt();
    call.state.session = call.options.store.connect(call.state.session.id, 'playback');
  }
  call.state.awayAt = undefined;
  const welcome = () => {
    call.channel.send(
      JSON.stringify(welcomeFrame(call.state.session, call.options, token, claim.resumed)),
    );
  };
  replaceClientProvider(call, claim.resumed, idleClosed, welcome);
  call.work.attach();
}

function replaceClientProvider(
  call: CallRuntime,
  resumed: boolean,
  idleClosed: boolean,
  welcome: () => void,
): void {
  if (!resumed || idleClosed || call.recovery.allow('client.resume', 'transport_lost', 'control'))
    openProvider(call, false, welcome, idleClosed);
}

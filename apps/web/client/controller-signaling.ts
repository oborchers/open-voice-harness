import { decodeAudio } from '@ovh/core/contracts';
import type {
  AudioContext,
  AudioKey,
  AudioWelcome,
  AudioSignal,
  AudioWork,
  LiveEvent,
  RtcEventChannel,
} from '@ovh/core/contracts';
import { callWarning, terminalBeforeWelcome } from './reconnect';
import { limitLine } from '../state/call';
import type { ClientContext } from './controller-context';
import { power } from './controller-power';

export async function receive(
  c: ClientContext,
  value: string | Uint8Array,
  token: number,
): Promise<void> {
  if (typeof value !== 'string') {
    if (!c.welcome) return;
    const packet = decodeAudio(value);
    if (c.prepared) c.device?.receive(packet);
    else c.pendingAudio.push(packet);
    return;
  }
  const event = JSON.parse(value) as
    AudioWelcome | LiveEvent | AudioSignal | AudioContext | AudioWork | AudioKey;
  if (event.type === 'welcome') return acceptWelcome(c, event, token);
  if (event.type === 'connection') return connection(c, event, token);
  if (event.type === 'work') return c.working.work(event.active);
  if (event.type === 'key') return c.ports.key?.(event.action);
  if (event.type !== 'ready') return liveEvent(c, event, token);
  if (c.welcome && event.providerGen !== c.welcome.providerGen) return;
  c.providerReady = true;
  c.device?.rtcProviderReady?.(true);
  c.startup.mark('provider_ready');
  c.ready();
}
function acceptWelcome(c: ClientContext, event: AudioWelcome, token: number): Promise<void> {
  c.socketReady = true;
  if (!event.resumed || event.providerGen !== c.welcome?.providerGen) {
    c.ports.context?.(undefined);
    c.exchange?.reset();
  }
  c.welcome = event;
  c.startup.welcome(event.startupTracing === true);
  c.ports.record?.('transport', event.transport ?? 'websocket');
  c.resumeToken = event.resumeToken;
  c.ports.resume?.write(event.resumeToken);
  c.rtcReady = false;
  return configure(c, event, token);
}
async function liveEvent(
  c: ClientContext,
  event: LiveEvent | AudioContext,
  token: number,
): Promise<void> {
  if (event.providerGen !== c.welcome?.providerGen) return;
  if (event.type === 'rtc.command') return c.device?.command?.(event.data);
  observeLiveActivity(c, event);
  if (event.type === 'transportRenewed') transportReady(c, event.phase === 'completed');
  else if (event.type === 'rtc.offer_requested') await offer(c, token, event.channel);
  else if (event.type === 'rtc.disconnected' || event.type === 'rtc.close_requested')
    peerGone(c, event.type);
  else if (event.type === 'paused') power(c, 'standby');
  else if (event.type === 'resumed') power(c, 'active');
  else if (event.type === 'error') await c.finish('lost');
}
function peerGone(c: ClientContext, type: 'rtc.disconnected' | 'rtc.close_requested'): void {
  if (type === 'rtc.close_requested') {
    c.rtcReady = false;
    c.device?.disconnect?.();
    return;
  }
  c.providerReady = false;
  c.working.interrupt();
  c.device?.rtcProviderReady?.(false);
}
function transportReady(c: ClientContext, ready: boolean): void {
  c.providerReady = ready;
  if (!ready) c.working.interrupt();
  if (c.phase === 'active') c.notices.status(ready ? 'active' : 'reconnecting');
  else if (ready) c.ready();
}
function observeLiveActivity(c: ClientContext, event: LiveEvent | AudioContext): void {
  if (event.type === 'context') return c.ports.context?.(event);
  c.notices.observe(event, c.phase);
  if (event.type === 'transcript' && c.everReady) c.exchange?.observe(event);
  if (event.type === 'transcript' && event.role === 'user')
    c.ports.record?.('received words', event.text);
  if (event.type === 'transcript' && event.role === 'user' && event.text.trim())
    c.device?.confirmUser?.();
}
async function offer(c: ClientContext, token: number, events?: RtcEventChannel): Promise<void> {
  const generation = c.welcome?.providerGen;
  const sdp = await c.device?.offer?.(events);
  if (sdp && token === c.token && generation === c.welcome?.providerGen) {
    c.startup.mark('offer_sent');
    c.send({ type: 'webrtc_offer', ...c.generations(), sdp });
  }
}
async function connection(c: ClientContext, event: AudioSignal, token: number): Promise<void> {
  if (terminalBeforeWelcome(event.reason, c.welcome)) return c.finish(event.reason, event.message);
  if (event.reason === 'webrtc_answer') return answer(c, event, token);
  if (
    !['provider_generation', 'reconnecting'].includes(event.reason) &&
    event.providerGen !== c.welcome?.providerGen
  )
    return;
  if (event.reason === 'power') {
    power(c, event.power ?? 'active');
  } else if (event.reason === 'provider_generation' && c.welcome) {
    await generation(c, event, token);
  } else if (connectionNotice(c, event)) {
    return;
  } else if (event.reason === 'reconnecting') {
    recover(c);
  } else {
    const device = c.device;
    const line = limitLine(event.reason, c.welcome);
    await c.finish(event.reason);
    if (line) await device?.say?.(line);
  }
}
function connectionNotice(c: ClientContext, event: AudioSignal): boolean {
  if (callWarning(event, c.device, c.ports)) return true;
  const { reason } = event;
  if (reason === 'playback_replay_gap') {
    c.notices.gap(c.phase === 'active');
    return true;
  } else if (reason !== 'restoring_conversation') return false;
  c.notices.status(reason);
  return true;
}
function recover(c: ClientContext): void {
  c.providerReady = false;
  c.working.interrupt();
  c.reconnecting = true;
  if (c.phase !== 'waking') c.phase = 'reconnecting';
  c.notices.status('reconnecting');
}
async function generation(c: ClientContext, event: AudioSignal, token: number): Promise<void> {
  if (event.providerGen !== c.welcome!.providerGen) {
    c.rtcReady = false;
    c.providerReady = false;
    c.working.interrupt();
    c.startup.newProvider();
    c.ports.context?.(undefined);
    c.exchange?.reset();
  }
  c.welcome!.providerGen = event.providerGen;
  c.welcome!.playbackEpoch = event.playbackEpoch ?? c.welcome!.playbackEpoch;
  restoreActivity(c);
  await configure(c, c.welcome!, token);
}
async function configure(c: ClientContext, welcome: AudioWelcome, token: number): Promise<void> {
  const configuration = ++c.configuration;
  c.prepared = false;
  c.pendingAudio.length = 0;
  await c.device!.configure({ ...welcome });
  if (token !== c.token || configuration !== c.configuration) return;
  c.prepared = true;
  c.startup.mark('device_configured');
  for (const packet of c.pendingAudio) c.device?.receive(packet);
  c.pendingAudio.length = 0;
  c.ready();
}
async function answer(c: ClientContext, event: AudioSignal, token: number): Promise<void> {
  if (event.providerGen !== c.welcome?.providerGen || !event.sdp) return;
  c.startup.mark('answer_received');
  await c.device?.answer?.(event.sdp);
  if (token !== c.token || event.providerGen !== c.welcome?.providerGen) return;
  c.rtcReady = true;
  c.ready();
}
function restoreActivity(c: ClientContext): void {
  const event = c.lastSpeech;
  if (event)
    c.send({
      type: 'activity',
      ...c.generations(),
      speaking: event.speaking,
      probability: event.probability,
      time: event.time,
    });
}

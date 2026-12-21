import type { ClientContext } from './controller-context';

export function power(c: ClientContext, state: string): void {
  if (state === 'message_wake_unsupported') {
    c.notices.status(state);
    return;
  }
  if (state === 'closed' || state === 'standby') idlePower(c, state);
  else activePower(c, state);
  c.notices.status(state);
}
function idlePower(c: ClientContext, state: string): void {
  c.output(false);
  c.working.interrupt();
  if (state === 'closed') {
    c.rtcReady = false;
    c.device?.disconnect?.();
  }
  if (c.phase === 'standby' && c.localCapture === (state === 'closed')) return;
  c.localCapture = state === 'closed';
  c.phase = 'standby';
  c.providerReady = false;
  c.device?.power?.(state);
  void c.device?.play('standby').catch(() => c.finish('error'));
}
function activePower(c: ClientContext, state: string): void {
  if (state === 'waking') {
    if (c.phase === 'waking') return;
    c.phase = 'waking';
    c.device?.power?.('active');
    void c.device?.play('wake').catch(() => c.finish('error'));
  } else if (state === 'active') {
    if (c.welcome?.transport === 'webrtc' && !c.rtcEstablished()) return;
    if (c.phase === 'standby') void c.device?.play('wake').catch(() => c.finish('error'));
    c.phase = 'active';
    c.providerReady = true;
    c.device?.power?.('active');
  }
}

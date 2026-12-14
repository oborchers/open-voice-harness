import { expect, test } from 'bun:test';
import { FakeLive } from '@ovh/live';
import type { ClientLink } from '@ovh/core/contracts';
import { RtcRelay } from '../../packages/server/src/ingress/rtc-relay';
import { harness } from './helpers';

test('RTC relay retries only failed current negotiation and fences late answers', async () => {
  const { store } = harness();
  const session = store.resume('/test');
  const live = new FakeLive();
  let retry = 0,
    disconnected = 0,
    active = true;
  const sent: string[] = [];
  const link: ClientLink = {
    send(value) {
      sent.push(String(value));
      return true;
    },
    close() {},
  };
  let stateLink: ClientLink | undefined = link;
  const rtc = new RtcRelay({
    startup() {},
    live,
    send: (data) => {
      link.send(data);
    },
    state: () => ({ session, active, link: stateLink }),
    retry: () => retry++,
    disconnected: () => disconnected++,
  });
  const offer = {
    type: 'webrtc_offer',
    clientGen: 0,
    providerGen: 0,
    playbackEpoch: 0,
    sdp: 'offer',
  } as const;
  rtc.event({ type: 'rtc.disconnected', providerGen: 0 });
  expect(disconnected).toBe(1);
  expect(() => rtc.control(offer, link)).toThrow('WebRTC offer is out of sequence');
  const adapter = live as FakeLive & { negotiate(sdp: string): Promise<string> };
  adapter.negotiate = () => Promise.reject(new Error('offline'));
  rtc.event({ type: 'rtc.offer_requested', providerGen: 0 });
  rtc.control(offer, link);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(retry).toBe(1);
  active = false;
  rtc.event({ type: 'rtc.offer_requested', providerGen: 0 });
  rtc.control(offer, link);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(retry).toBe(1);
  active = true;
  adapter.negotiate = () => Promise.resolve('answer');
  for (const current of [link, undefined]) {
    stateLink = current;
    rtc.event({ type: 'rtc.offer_requested', providerGen: 0 });
    rtc.control(offer, link);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }
  expect(sent).toHaveLength(1);
  stateLink = link;
  adapter.negotiate = (_sdp: string, answerReady?: (sdp: string) => void) => {
    answerReady?.('early answer');
    return Promise.resolve('early answer');
  };
  rtc.event({ type: 'rtc.offer_requested', providerGen: 0 });
  rtc.control(offer, link);
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[1]!)).toMatchObject({ reason: 'webrtc_answer', sdp: 'early answer' });
  await Promise.resolve();
  expect(sent).toHaveLength(2);
  store.close();
});

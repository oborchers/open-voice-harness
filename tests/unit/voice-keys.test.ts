import { expect, test } from 'bun:test';
import type { Store } from '@ovh/core';
import type { Event, ExternalInput, LiveAdapter, SessionId } from '@ovh/core/contracts';
import { VoiceKeys } from '../../packages/server/src/ingress/voice-keys';

const session = 'session' as SessionId;

function keys() {
  let observe!: (event: Event) => void;
  const sent: string[] = [];
  const provider = { takes: true as boolean | 'broken', subscribed: true };
  const store = {
    subscribe(listener: (event: Event) => void) {
      observe = listener;
      return () => (provider.subscribed = false);
    },
    external: () => {},
    voice: { now: () => 0 },
  } as unknown as Store;
  const live = {
    inject(input: ExternalInput, mode: string) {
      if (provider.takes === 'broken') throw new Error('Provider is disconnected');
      if (provider.takes) sent.push(`${mode} ${input.text}`);
      return provider.takes;
    },
  } as unknown as LiveAdapter;
  const under = new VoiceKeys({ store, sessionId: session, live });
  const report = async (type: string, data: object, sessionId = session) => {
    observe({ type, data, sessionId } as unknown as Event);
    await Promise.resolve();
  };
  /** The browser turns the microphone off and the caller turns it on again. */
  const toggle = async () => {
    await report('microphone.state', { state: 'paused' });
    await report('microphone.state', { state: 'on' });
  };
  return { under, sent, provider, report, toggle };
}

const note = `silent {"call":{"microphone":"on","note":"The caller's microphone is on again: you hear them."}}`;

test('news that the provider cannot take waits for its next connection', async () => {
  for (const takes of [false, 'broken'] as const) {
    const f = keys();
    f.under.pressed('microphone_off');
    f.provider.takes = takes;
    await f.toggle();
    expect(f.sent).toEqual([]);
    f.provider.takes = true;
    f.under.flush();
    f.under.flush();
    expect(f.sent).toEqual([note]);
  }
});

test('only what the model turned off, in this call and this conversation, is news', async () => {
  const f = keys();
  await f.toggle();
  await f.report('playback.sound', { off: false });
  f.under.pressed('microphone_off');
  await f.report('microphone.state', { state: 'paused' }, 'other' as SessionId);
  await f.report('microphone.state', { state: 'on' }, 'other' as SessionId);
  f.under.reset();
  await f.toggle();
  f.under.pressed('sound_off');
  await f.report('playback.sound', { off: true });
  f.under.reset();
  await f.report('playback.sound', { off: false });
  expect(f.sent).toEqual([]);
  f.under.close();
  expect(f.provider.subscribed).toBe(false);
});

test('pressing off again drops news that had not reached the model', async () => {
  const f = keys();
  f.under.pressed('microphone_off');
  f.provider.takes = false;
  await f.toggle();
  f.under.pressed('microphone_off');
  f.provider.takes = true;
  f.under.flush();
  expect(f.sent).toEqual([]);
});

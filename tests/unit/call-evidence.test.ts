import { expect, test } from 'bun:test';
import type { AudioControl, Event } from '@ovh/core/contracts';
import { reportTimeline } from '../../packages/server/src/ingress/report-data';
import { parseAudioControl } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { DeviceState } from '../../apps/web/client/ports';
import { MediaLog } from '../../apps/web/platform/media-log';
import { MicrophoneLog } from '../../apps/web/platform/device-log';
import { receive } from '../../apps/web/client/controller-signaling';
import type { ClientContext } from '../../apps/web/client/controller-context';
import { toolOfferRecord } from '../../packages/server/src/bootstrap/tool-offer-record';
import { profileText } from '@ovh/core';
import { rtcFixture } from './rtc-fixture';

const interventions = (states: DeviceState[]) =>
  states.flatMap(({ intervention }) =>
    intervention ? [`${intervention.target} ${intervention.action} ${intervention.reason}`] : [],
  );
const receptions = (states: DeviceState[]) =>
  states.flatMap(({ reception }) => (reception ? [reception] : []));

test('one report per answer names every step on the way to the first sound', async () => {
  const f = rtcFixture();
  await f.open();
  const element = f.audios[0] as unknown as HTMLAudioElement;
  f.rtc.reception!.announced();
  f.track.onunmute!(new Event('unmute'));
  element.onplaying!(new Event('playing'));
  element.onwaiting!(new Event('waiting'));
  f.discardPackets(3);
  await f.tick(true);
  f.track.onmute!(new Event('mute'));
  element.onpause!(new Event('pause'));
  expect(receptions(f.states)).toEqual([]);
  for (let i = 0; i < 8; i++) await f.tick();
  const [first, ...more] = receptions(f.states);
  expect(more).toEqual([]);
  expect(first).toMatchObject({ connection: 0, packetsDiscarded: 3 });
  for (const mark of [
    'announced',
    'stream',
    'packet',
    'unmuted',
    'muted',
    'playing',
    'paused',
    'waiting',
    'sound',
  ] as const)
    expect(first![`${mark}Ms`]).toBeGreaterThan(0);
  expect(first!.soundMs).toBeGreaterThan(first!.streamMs!);
  // The next answer reports only what happened to it.
  await f.tick(true);
  for (let i = 0; i < 8; i++) await f.tick();
  const second = receptions(f.states)[1]!;
  expect(second.streamMs).toBeUndefined();
  expect(second.packetsDiscarded).toBe(0);
  expect(second.soundMs).toBeGreaterThan(first!.soundMs!);
  f.rtc.closePeer();
});

test('an announced answer that never sounds is still reported', async () => {
  const f = rtcFixture();
  await f.open();
  f.rtc.reception!.announced();
  await f.tick();
  f.rtc.reception!.announced();
  expect(receptions(f.states)).toHaveLength(1);
  expect(receptions(f.states)[0]!.soundMs).toBeUndefined();
  f.rtc.closePeer();
  expect(receptions(f.states)).toHaveLength(2);
});

test('every change of the RTC output is reported once with its reason', async () => {
  const f = rtcFixture();
  await f.open();
  f.rtc.suspect(true);
  f.time.advance(100);
  f.rtc.suspect(false);
  f.time.advance(2000);
  f.rtc.stop('transcript');
  f.rtc.release('quiet');
  f.rtc.stop(undefined, 'device');
  f.rtc.setSound(true);
  f.rtc.release('audio_context_resumed');
  f.rtc.setSound(false);
  expect(interventions(f.states)).toEqual([
    'output lowered speech_suspected',
    'output released suspicion_over',
    'output muted speech',
    'output released quiet',
    'output muted device',
    'output released sound_on',
  ]);
  f.rtc.closePeer();
});

test('the microphone is reported once per change and per cause', () => {
  const states: DeviceState[] = [];
  const microphone = new MicrophoneLog(
    new MediaLog(
      () => 5,
      (state) => states.push(state),
    ),
  );
  microphone.enabled(true, 'user_unmute');
  microphone.enabled(false, 'awaiting_provider');
  microphone.enabled(false, 'awaiting_provider');
  microphone.enabled(false, 'user_mute');
  microphone.replaced('devicechange');
  microphone.enabled(true, 'provider_ready');
  expect(interventions(states)).toEqual([
    'microphone paused awaiting_provider',
    'microphone paused user_mute',
    'microphone replaced devicechange',
    'microphone released provider_ready',
  ]);
});

test('a noisy device cannot fill the log', () => {
  let now = 0;
  const states: DeviceState[] = [];
  const log = new MediaLog(
    () => now,
    (state) => states.push(state),
  );
  for (let i = 0; i < 100; i++) log.intervention('output', 'muted', 'manual');
  expect(states).toHaveLength(60);
  now = 60_000;
  log.reception({ connection: 0 });
  expect(states).toHaveLength(61);
});

test('the wire accepts both reports on the existing diagnostic control', () => {
  const control: AudioControl = {
    type: 'diagnostic',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    time: 2,
    intervention: { target: 'microphone', action: 'paused', reason: 'user_mute' },
    reception: { connection: 0, soundMs: 1, packetsDiscarded: 0 },
  };
  expect(parseAudioControl(control)).toEqual(control);
});

test('the page passes the provider output start to the device', async () => {
  let announced = 0;
  const context = {
    welcome: { providerGen: 1 },
    device: { announced: () => announced++ },
    notices: { observe() {} },
    phase: 'active',
  } as unknown as ClientContext;
  await receive(context, JSON.stringify({ type: 'outputStarted', providerGen: 1 }), 0);
  expect(announced).toBe(1);
});

test('the session report keeps the page clock of an intervention apart from the server time', () => {
  const data = {
    time: 1234,
    intervention: { target: 'output', action: 'muted', reason: 'speech' },
  };
  const [row] = reportTimeline([
    { seq: 1, time: '2026-01-01T00:00:00.000Z', type: 'playback.diagnostic', refs: [], data },
  ] as unknown as Event[]);
  expect(row!.observations).toEqual(data);
  expect(row!.time).toBe('2026-01-01T00:00:00.000Z');
});

test('the offer record holds names, size and digests, never text', () => {
  const events: unknown[] = [];
  const store = {
    recordEvent: (_: string, type: string, data: unknown) => events.push({ type, data }),
  } as unknown as Store;
  const record = toolOfferRecord(store, 'ses_1' as never);
  const tool = { name: 'agent_submit', description: 'secret words', parameters: {} };
  record.opened(
    {
      providerGen: 2,
      history: [],
      instructions: profileText('private instructions'),
      backendInstructions: profileText('backend'),
      tools: [tool],
      hostedTools: [{ type: 'web_search' }],
    },
    'gpt-live',
  );
  record.changed([tool], [{ ...tool, name: 'mcp_call' }], 'sent');
  record.opened({ providerGen: 3, history: [], instructions: profileText('x') }, 'fake');
  record.opened(
    {
      providerGen: 4,
      history: [],
      instructions: profileText('x'),
      options: { provider: { responses: { hostedTools: [{ type: 'file_search' }] } } },
    },
    'gpt-live',
  );
  expect(events[0]).toMatchObject({
    type: 'provider.tools',
    data: { providerGen: 2, tools: ['agent_submit', 'web_search'] },
  });
  expect(JSON.stringify(events)).not.toContain('secret words');
  expect(JSON.stringify(events)).not.toContain('private instructions');
  expect(events[1]).toEqual({
    type: 'provider.tools',
    data: { added: ['mcp_call'], removed: ['agent_submit'], status: 'sent' },
  });
  expect(events[2]).toMatchObject({ data: { tools: [] } });
  expect(events[3]).toMatchObject({ data: { tools: ['file_search'] } });
});

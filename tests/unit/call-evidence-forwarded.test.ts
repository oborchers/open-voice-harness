import { expect, test } from 'bun:test';
import { rtcFixture, rtcWelcome, settleRtc } from './rtc-fixture';

const channelConfig = {
  label: 'events',
  connection: 1,
  mute: '"output.interrupted"',
  unmute: '"output.audio.start"',
  farewell: '{"event_type":"interaction.cancel"}',
};

test('a call over the forwarded data channel logs each announcement and what the page muted', async () => {
  const f = rtcFixture();
  f.rtc.configure({ ...rtcWelcome, detector: { implementation: 'silero' } });
  await f.rtc.offer(f.stream, channelConfig);
  const peer = f.peers[0]!;
  peer.ontrack!({ track: f.track, streams: [f.stream], receiver: peer.receiver });
  await f.rtc.answer('answer');
  const provider = async (type: string) => {
    peer.channel!.receive(JSON.stringify({ event_type: type }));
    await settleRtc();
  };

  await provider('output.audio.start');
  // The server reports the same start later. The page has marked it already.
  f.rtc.announced();
  for (let i = 0; i < 20; i++) await f.tick(true);
  await provider('output.interrupted');
  await provider('output.audio.start');
  for (let i = 0; i < 8; i++) await f.tick();

  const reports = f.states.flatMap(({ reception }) => (reception ? [reception] : []));
  expect(reports[0]!.announcedMs).toBeLessThan(reports[0]!.soundMs!);
  const interventions = f.states.flatMap(({ intervention }) =>
    intervention ? [`${intervention.target} ${intervention.action} ${intervention.reason}`] : [],
  );
  expect(interventions).toEqual([
    'microphone paused first_sound',
    'microphone released first_sound_over',
    'output muted provider_interrupted',
    'output released next_answer',
  ]);
  f.rtc.closePeer();
  // One announcement per answer, also for the second one, which never made a sound.
  const announced = f.states.filter(({ reception }) => reception?.announcedMs !== undefined);
  expect(announced).toHaveLength(2);
});

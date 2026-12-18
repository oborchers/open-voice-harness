import { expect, test } from 'bun:test';
import { liveFixture, sdpOffer } from '../conformance/live';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { harness } from './helpers';
import { virtualTime } from './time';
import { VoiceReplyWatchdog } from '../../packages/server/src/ingress/voice-reply-watchdog';

for (const transport of ['websocket', 'webrtc'] as const) {
  test(`${transport} preserves received speech boundaries and nested response lifecycle in diagnostics`, async () => {
    const f = liveFixture('gpt-live', {
      model: 'gpt-live-1.1',
      transport,
      responsesModel: 'gpt-6-luna',
    });
    const time = virtualTime();
    const { store } = harness(undefined, time.clock);
    const session = store.resume('/fixture');
    f.live.subscribe((event) => store.recordEvent(session.id, `live.${event.type}`, event));
    try {
      f.connect(0);
      if (transport === 'webrtc') await f.live.negotiate!(sdpOffer);
      else {
        await Promise.resolve();
        f.peer.receive({ type: 'session.started' });
      }
      for (const [index, type] of [
        'input_audio_buffer.speech_stopped',
        'response.created',
        'response.done',
        'response.completed',
      ].entries()) {
        time.advance(100);
        const event = {
          type,
          response: { id: 'response', status: 'completed' },
          start_ms: 10,
          end_ms: 20,
        };
        f.peer.receive(
          index === 0
            ? { ...event, event_id: `event-${index}` }
            : {
                type: 'response.event',
                event_id: `event-${index}`,
                delegation_id: 'delegation',
                event,
              },
        );
      }
      const timeline = sessionReport(store.events(0), f.profile).timeline.filter(
        (e) => e.type === 'live.providerEvent',
      );
      expect(timeline).toHaveLength(4);
      expect(timeline[0]).toMatchObject({
        time: '2026-12-10T12:00:00.100Z',
        providerGen: 0,
        observations: {
          eventType: 'input_audio_buffer.speech_stopped',
          providerEventId: 'event-0',
          providerTiming: { startMs: 10, endMs: 20 },
        },
      });
      expect(timeline[1]).toMatchObject({
        time: '2026-12-10T12:00:00.200Z',
        observations: {
          eventType: 'response.created',
          responseId: 'response',
          delegationId: 'delegation',
          status: 'completed',
        },
      });
      expect(timeline[2]?.observations['eventType']).toBe('response.done');
      expect(timeline[3]?.observations['eventType']).toBe('response.completed');
    } finally {
      f.close();
      store.close();
    }
  });

  test(`${transport} watchdog sends a Live instruction through the fake provider, never a backend retry`, async () => {
    const f = liveFixture('gpt-live', {
      model: 'gpt-live-1.1',
      transport,
      responsesModel: 'gpt-6-luna',
    });
    const time = virtualTime();
    const { store } = harness(undefined, time.clock);
    const session = store.resume('/fixture');
    const watchdog = new VoiceReplyWatchdog({
      store,
      id: session.id,
      live: f.live,
      scheduler: time.scheduler,
      instruction: f.profile.strings['reply_recovery'],
      state: () => ({ active: true, ready: true, away: false }),
    });
    f.live.subscribe((event) => watchdog.event(event));
    try {
      f.connect(0);
      if (transport === 'webrtc') await f.live.negotiate!(sdpOffer);
      else {
        await Promise.resolve();
        f.peer.receive({ type: 'session.started' });
      }
      f.peer.receive({
        type: 'session.input_transcript.delta',
        delta: 'Please answer',
        start_ms: 0,
        end_ms: 200,
      });
      time.advance(8000);
      const command = JSON.parse(f.peer.sent.at(-1)!) as { type: string; content: string };
      expect(command.type).toBe('session.instructions.append');
      expect(command.content).toBe(f.profile.strings['reply_recovery']!);
      expect(
        f.peer.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === 'response.create'),
      ).toBe(false);
      expect(store.events(0).at(-1)?.type).toBe('live.reply_recovery');
    } finally {
      watchdog.reset();
      f.close();
      store.close();
    }
  });
}

test('minimal lifecycle events omit absent fields and retain a direct response reference', async () => {
  const { observeGptEvent } = await import('../../packages/live/src/gpt-event-observation');
  const observations: object[] = [];
  observeGptEvent({ type: 'response.failed', response_id: 'failed-response' }, 3, (event) =>
    observations.push(event),
  );
  observeGptEvent({ type: 'input_audio_buffer.speech_stopped' }, 3, (event) =>
    observations.push(event),
  );
  expect(observations).toEqual([
    {
      type: 'providerEvent',
      providerGen: 3,
      eventType: 'response.failed',
      responseId: 'failed-response',
    },
    { type: 'providerEvent', providerGen: 3, eventType: 'input_audio_buffer.speech_stopped' },
  ]);
});

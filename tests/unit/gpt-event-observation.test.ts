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

test('a correction during delegated work gets one Live instruction and the work goes on', async () => {
  const f = liveFixture('gpt-live', {
    model: 'gpt-live-1.1',
    transport: 'websocket',
    responsesModel: 'gpt-6-luna',
  });
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const watchdog = new VoiceReplyWatchdog({
    store,
    id: store.resume('/fixture').id,
    live: f.live,
    scheduler: time.scheduler,
    instruction: f.profile.strings['reply_recovery'],
    state: () => ({ active: true, ready: true, away: false }),
  });
  f.live.subscribe((event) => watchdog.event(event));
  const nested = (event: object) =>
    f.peer.receive({ type: 'response.event', delegation_id: 'delegation', event });
  const call = (id: string) => {
    nested({ type: 'response.created', response: { id } });
    nested({
      type: 'response.output_item.done',
      response_id: id,
      item: { type: 'function_call', call_id: id, name: 'read', arguments: '{}' },
    });
  };
  try {
    f.connect(0);
    await Promise.resolve();
    f.peer.receive({ type: 'session.started' });
    call('first');
    const before = f.peer.sent.length;
    f.peer.receive({
      type: 'session.input_transcript.delta',
      delta: 'No, ask the other team',
      start_ms: 0,
      end_ms: 200,
    });
    // The earlier work announces its next call after the correction.
    nested({ type: 'response.completed', response: { id: 'first' } });
    time.advance(8000);
    const sent = () =>
      f.peer.sent.slice(before).map((raw) => (JSON.parse(raw) as { type: string }).type);
    expect(sent()).toEqual(['session.instructions.append']);
    expect(f.live.immediateWork).toBe(true);
    const requested = f.events.find((event) => event.type === 'toolRequested')!;
    f.live.submitToolResult(requested.callId, f.envelope('done'));
    expect(sent()).toEqual([
      'session.instructions.append',
      'response.item.create',
      'response.create',
    ]);
    // The reply and a late caption tail end this turn.
    f.peer.receive({ type: 'session.output_transcript.delta', delta: 'Asking them now' });
    f.peer.receive({
      type: 'session.input_transcript.delta',
      delta: ' please',
      start_ms: 200,
      end_ms: 300,
    });
    time.advance(60000);
    expect(sent()).toHaveLength(3);
  } finally {
    watchdog.reset();
    f.close();
    store.close();
  }
});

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

test('a carried out call control is reported to the voice model as settled, a refused one is not', async () => {
  const f = liveFixture('gpt-live', {
    model: 'gpt-live-1.1',
    transport: 'websocket',
    responsesModel: 'gpt-6-luna',
  });
  const run = (id: string, name: string, result: object) => {
    const nested = (event: object) =>
      f.peer.receive({ type: 'response.event', delegation_id: 'delegation', event });
    nested({ type: 'response.created', response: { id } });
    nested({
      type: 'response.output_item.done',
      response_id: id,
      item: { type: 'function_call', call_id: id, name, arguments: '{}' },
    });
    nested({ type: 'response.completed', response: { id } });
    const requested = f.events.filter((event) => event.type === 'toolRequested').at(-1)!;
    const before = f.peer.sent.length;
    f.live.submitToolResult(requested.callId, {
      ...f.envelope(JSON.stringify({ status: 'succeeded', result })),
      source: `tool:${name}`,
    });
    return f.peer.sent
      .slice(before)
      .map((raw) => JSON.parse(raw) as { type: string; content?: string });
  };
  try {
    f.connect(0);
    await Promise.resolve();
    f.peer.receive({ type: 'session.started' });
    const result = ['response.item.create', 'response.create'];
    const settled = run('off', 'call_control', { accepted: true });
    expect(settled.map(({ type }) => type)).toEqual(['session.thinking.append', ...result]);
    expect(settled[0]?.content).toContain('do not delegate it again');
    for (const [id, name, accepted] of [
      ['refused', 'call_control', false],
      ['other', 'read', true],
    ] as const)
      expect(run(id, name, { accepted }).map(({ type }) => type)).toEqual(result);
  } finally {
    f.close();
  }
});

import { expect, test } from 'bun:test';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
import { GptWebRtc } from '@ovh/live';
import type {
  ClientLink,
  LiveAdapter,
  LiveConnect,
  LiveSocketEvents,
  Scheduler,
  WebRtcProvider,
} from '@ovh/core/contracts';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { sdpOffer } from '../conformance/live';
import { resolvedLive } from '../live/configured-adapter';
import { ScriptedGemini } from './call-recovery-gemini';
import { google } from './gemini-fixture';
import { digest, harness } from './helpers';
import { virtualTime } from './time';

const settle = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

/** A call from the browser through the relay, with a real adapter and a real store. */
function call(
  adapter: 'gpt-live' | 'gemini-live',
  live: (scheduler: Scheduler) => LiveAdapter,
  time = virtualTime(),
  input: Partial<LiveConnect> = {},
) {
  const { store } = harness(undefined, time.clock);
  const id = store.resume('/test').id;
  const provider = live(time.scheduler);
  const profile = {
    ...effectiveConfig([], false).values.profile,
    live: { adapter, adapters: { [adapter]: { model: input.model ?? 'model' } } },
    recovery: { renewalMinSeconds: 1 },
  };
  let tokens = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live: provider,
    lease: new LastClient(),
    profile,
    resolved: resolvedLive(profile),
    input: () => ({
      instructions: profileText('prompt'),
      history: [],
      providerGen: 0,
      ...input,
    }),
    scheduler: time.scheduler,
    digest,
    token: () => `token-${++tokens}`,
  });
  const page: Record<string, unknown>[] = [];
  const link: ClientLink = {
    send(data) {
      if (typeof data === 'string') page.push(JSON.parse(data) as Record<string, unknown>);
      return true;
    },
    close() {},
  };
  relay.attach(link);
  const generations = () => {
    const { clientGen, providerGen, playbackEpoch } = store.snapshot(id).session;
    return { clientGen, providerGen, playbackEpoch };
  };
  const send = (control: object) => relay.receive(link, JSON.stringify(control));
  const envelope = (resultId: string) =>
    externalEnvelope(store, id, {
      id: resultId,
      source: 'tool:lookup',
      kind: 'tool_result',
      time: time.clock.now(),
      text: JSON.stringify({ status: 'succeeded' }),
    });
  return {
    store,
    time,
    page,
    provider,
    generations,
    send,
    envelope,
    result(callId: string, resultId = 'call_1', providerGen = generations().providerGen) {
      provider.submitToolResult(callId, envelope(resultId), providerGen);
    },
    /** What the event table says about tool results, in order. */
    evidence() {
      return store
        .events(0)
        .filter((event) => event.type === 'live.toolResultDelivery')
        .map((event) => event.data as Record<string, unknown>);
    },
    outcomes() {
      return this.evidence().map((data) => data['outcome']);
    },
    /** Every write of evidence fails from now on. */
    breakEvidence() {
      const record = store.recordEvent.bind(store);
      store.recordEvent = (session, type, data) => {
        if (type === 'live.toolResultDelivery') throw new Error('database is locked');
        record(session, type, data);
      };
    },
    done() {
      relay.close();
      store.close();
    },
  };
}

async function gptCall() {
  const sideband: LiveSocketEvents[] = [];
  const commands: Record<string, unknown>[] = [];
  let refused: (type: unknown) => boolean = () => false;
  const webRtc: WebRtcProvider = {
    create: () =>
      Promise.resolve({
        answer: 'answer',
        attach(events) {
          sideband.push(events);
          return Promise.resolve({
            send(data) {
              const command = JSON.parse(data) as Record<string, unknown>;
              if (refused(command['type'])) return false;
              commands.push(command);
              return true;
            },
            close() {},
          });
        },
        close: () => Promise.resolve(),
      }),
  };
  const f = call(
    'gpt-live',
    (scheduler) => new GptWebRtc(webRtc, scheduler, digest, 1000),
    virtualTime(),
    { model: 'gpt-live-1.1', voice: 'nuri', options: { backendModel: 'test-backend' } },
  );
  f.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  f.send({ type: 'webrtc_offer', ...f.generations(), sdp: 'offer' });
  await settle();
  const report = (event: object) =>
    sideband.at(-1)!.message(JSON.stringify({ type: 'response.event', delegation_id: 'd', event }));
  let callId = '';
  const subscribed = f.provider.subscribe((event) => {
    if (event.type === 'toolRequested') callId = event.callId;
  });
  report({ type: 'response.created', response: { id: 'r' } });
  report({
    type: 'response.output_item.done',
    response_id: 'r',
    item: { type: 'function_call', call_id: 'c', name: 'lookup', arguments: '{}' },
  });
  report({ type: 'response.completed', response: { id: 'r' } });
  subscribed();
  return {
    ...f,
    callId,
    sent: () => commands.filter((command) => command['type'] === 'response.item.create'),
    continued: () => commands.filter((command) => command['type'] === 'response.create').length,
    refuse(type?: string) {
      refused = (sent) => type === undefined || sent === type;
    },
    loseSideband: () => sideband.at(-1)!.closed(),
    async reattach() {
      f.time.advance(1000);
      await settle();
    },
  };
}

test('GPT-Live: a result held without the sideband is recorded and sent once on its return', async () => {
  const f = await gptCall();
  const providerGen = f.generations().providerGen;
  f.loseSideband();
  f.result(f.callId);
  expect(f.evidence()).toEqual([
    {
      type: 'toolResultDelivery',
      providerGen,
      callId: f.callId,
      resultId: 'call_1',
      outcome: 'held',
    },
  ]);
  expect(f.sent()).toEqual([]);
  await f.reattach();
  expect(f.sent()).toHaveLength(1);
  expect(f.continued()).toBe(1);
  expect(f.outcomes()).toEqual(['held', 'sent']);
  // A second result of the same call reaches nobody.
  f.result(f.callId);
  expect(f.sent()).toHaveLength(1);
  expect(f.outcomes()).toEqual(['held', 'sent', 'dropped']);
  f.done();
});

test('GPT-Live: hang-up drops a held result, and a result of the old session stays recorded', async () => {
  const f = await gptCall();
  const providerGen = f.generations().providerGen;
  f.loseSideband();
  f.result(f.callId);
  f.send({ type: 'finish' });
  expect(f.outcomes()).toEqual(['held', 'dropped']);
  f.result(f.callId, 'call_1', providerGen);
  expect(f.evidence().at(-1)).toMatchObject({ providerGen, outcome: 'dropped' });
  expect(f.outcomes()).toEqual(['held', 'dropped', 'dropped']);
  f.done();
});

test('GPT-Live: a refused send holds the result in the backend conversation until hang-up', async () => {
  const f = await gptCall();
  f.refuse();
  f.result(f.callId);
  // The refused send ends the connection at once. The record ends with what became of the result.
  expect(f.outcomes().at(-1)).toBe('dropped');
  expect(f.outcomes()).not.toContain('sent');
  f.done();
});

test('GPT-Live: a held result that was sent is not recorded as dropped afterwards', async () => {
  const f = await gptCall();
  f.loseSideband();
  f.result(f.callId);
  // On the return the result goes out and the request to go on is refused, which ends the session.
  f.refuse('response.create');
  await f.reattach();
  expect(f.sent()).toHaveLength(1);
  expect(f.outcomes()).toEqual(['held', 'sent']);
  f.done();
});

test('GPT-Live: a failing record changes neither what is sent nor what is held', async () => {
  const f = await gptCall();
  f.breakEvidence();
  f.loseSideband();
  f.result(f.callId);
  await f.reattach();
  expect(f.sent()).toHaveLength(1);
  expect(f.continued()).toBe(1);
  expect(f.evidence()).toEqual([]);
  expect(f.store.events(0).filter((event) => event.type === 'runtime.failure')).toEqual([]);
  f.done();
});

async function geminiCall() {
  const time = virtualTime();
  const gemini = new ScriptedGemini(time);
  const f = call('gemini-live', () => gemini, time, {
    model: 'gemini-live-1',
    voice: 'Kore',
    tools: [
      {
        name: 'lookup',
        description: 'Look up',
        parameters: { type: 'object', properties: {} },
        effect: 'read',
      },
    ],
  });
  const connect = async () => {
    f.send({ type: 'webrtc_offer', ...f.generations(), sdp: sdpOffer });
    await settle();
    f.time.advance(100);
  };
  f.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  await connect();
  gemini.fromGoogle(google.call('c1', 'lookup'));
  f.time.advance(200);
  const commands = () =>
    f.page.filter((frame) => frame['type'] === 'rtc.command' && frame['toolResult']);
  return {
    ...f,
    gemini,
    connect,
    commands,
    results: () => gemini.sent.filter((frame) => frame['event_type'] === 'function_result'),
    reconnect: () => gemini.fromGoogle(google.reconnect),
  };
}

test('Gemini Live: a result is offered to the page, which reports what became of it', async () => {
  const f = await geminiCall();
  const providerGen = f.generations().providerGen;
  f.result('c1');
  const [command] = f.commands();
  const toolResult = { callId: 'c1', resultId: 'call_1', providerGen };
  expect(command).toMatchObject({ toolResult });
  // The frame for Google carries nothing of the record.
  expect(Object.keys(JSON.parse(command!['data'] as string) as object).sort()).toEqual([
    'call_id',
    'event_type',
    'is_error',
    'name',
    'result',
  ]);
  const reported = f.generations();
  f.send({ type: 'tool_result_sent', ...reported, toolResult, sent: false });
  // The session ends and a new one takes its place. A late report of the old one still counts.
  f.gemini.say('user', 'Still there?');
  f.gemini.hangUp();
  f.time.advance(5000);
  await settle();
  expect(f.generations().providerGen).toBeGreaterThan(providerGen);
  const frames = f.gemini.sent.length;
  f.send({ type: 'tool_result_sent', ...reported, toolResult, sent: true });
  expect(f.gemini.sent).toHaveLength(frames);
  expect(f.evidence()).toEqual(
    ['offered', 'dropped', 'sent'].map((outcome) => ({
      type: 'toolResultDelivery',
      ...toolResult,
      outcome,
    })),
  );
  f.done();
});

test('Gemini Live: a result held over a new peer is offered once on its return', async () => {
  const f = await geminiCall();
  f.reconnect();
  f.result('c1');
  expect(f.outcomes()).toEqual(['held']);
  expect(f.results()).toEqual([]);
  await f.connect();
  expect(f.results()).toHaveLength(1);
  expect(f.outcomes()).toEqual(['held', 'offered']);
  f.done();
});

test.each([
  ['hang-up', (f: Awaited<ReturnType<typeof geminiCall>>) => f.send({ type: 'finish' })],
  ['the end of the session', (f: Awaited<ReturnType<typeof geminiCall>>) => f.gemini.hangUp()],
])('Gemini Live: %s drops a held result', async (_, end) => {
  const f = await geminiCall();
  const providerGen = f.generations().providerGen;
  f.reconnect();
  f.result('c1');
  end(f);
  expect(f.evidence().map((data) => [data['outcome'], data['providerGen']])).toEqual([
    ['held', providerGen],
    ['dropped', providerGen],
  ]);
  f.result('c1', 'call_1', providerGen);
  expect(f.outcomes()).toEqual(['held', 'dropped', 'dropped']);
  f.done();
});

test('Gemini Live: a failing record changes neither what is offered nor what is held', async () => {
  const f = await geminiCall();
  f.breakEvidence();
  f.reconnect();
  f.result('c1');
  await f.connect();
  expect(f.results()).toHaveLength(1);
  expect(f.commands()).toHaveLength(1);
  expect(f.evidence()).toEqual([]);
  expect(f.store.events(0).filter((event) => event.type === 'runtime.failure')).toEqual([]);
  f.done();
});

test('Gemini Live: a repeated call answered from the stored outcome leaves evidence', async () => {
  const f = await geminiCall();
  f.result('c1');
  f.gemini.fromGoogle(google.call('c2', 'lookup'));
  expect(f.evidence().map((data) => [data['callId'], data['resultId'], data['outcome']])).toEqual([
    ['c1', 'call_1', 'offered'],
    ['c2', 'call_1', 'offered'],
  ]);
  // A refusal of an invalid call names no result.
  f.gemini.fromGoogle(google.call('c3', 'unknown'));
  expect(f.evidence()).toHaveLength(2);
  f.done();
});

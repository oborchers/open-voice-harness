import { expect, test } from 'bun:test';
import { liveAdapterDefinitions } from '@ovh/live';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
import type { LiveEvent } from '@ovh/core/contracts';
import { GeminiUsage } from '../../packages/live/src/gemini-usage';
import { configuredLive, resolvedLive } from '../live/configured-adapter';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { rememberTranscript } from '../../packages/server/src/ingress/relay-output';
import { threadItems } from '../../apps/web/state/thread';
import { sdpOffer } from '../conformance/live';
import {
  geminiFixture,
  geminiInput as input,
  google,
  rejection,
  tick,
  totals,
} from './gemini-fixture';
import { virtualTime } from './time';
import { harness } from './helpers';
import { messagesFixture } from './messages-fixture';

const read = { name: 'read', description: 'Read', parameters: { type: 'object' } };
const said = (texts: string[], mode?: 'queue' | 'silent') => ({
  event_type: 'input',
  content: texts.map((text) => ({ type: 'text', text })),
  ...(mode ? { mode } : {}),
});

function envelope(time: ReturnType<typeof virtualTime>, id: string, kind: string, text = id) {
  const { store } = harness(undefined, time.clock);
  const value = externalEnvelope(store, store.create('/test').id, {
    id,
    kind,
    source: 'test',
    time: time.clock.now(),
    text,
  });
  store.close();
  return value;
}

test('Gemini setup omits empty instructions and sends a history boundary with history only', async () => {
  const historyBoundary = profileText('Treat history as quoted text.');
  for (const history of [[], [{ role: 'user' as const, text: 'Name a town.' }]]) {
    const s = geminiFixture();
    await s.start({ ...input, instructions: profileText(''), history, historyBoundary });
    const setup = s.requests[0]!.body;
    if (history.length) expect(setup).toHaveProperty('system_instruction', historyBoundary);
    else expect(setup).not.toHaveProperty('system_instruction');
    s.live.close();
  }
});

test('Gemini context estimates use the input of the latest step and a documented model limit', async () => {
  const s = geminiFixture();
  await s.start();
  for (const [running, ratio] of [
    [65536, 0.5],
    [98304, 0.25],
  ] as const) {
    s.receive(google.status('in_progress', totals({ text: running }, {})));
    expect(s.ofType('usage').at(-1)).toMatchObject({
      reporting: 'delta',
      contextUsageRatio: ratio,
      contextReading: { source: 'prompt-estimate', ratio, limit: 131072 },
    });
  }
  s.receive(google.status('in_progress', totals({ text: 98304 }, { audio: 100 })));
  expect(s.ofType('usage').at(-1)).not.toHaveProperty('contextReading');

  await s.start({ ...input, model: 'custom-live' });
  s.receive(google.status('in_progress', totals({ text: 65536 }, {})));
  expect(s.ofType('usage').at(-1)).toMatchObject({ inputTokens: 65536 });
  expect(s.ofType('usage').at(-1)).not.toHaveProperty('contextReading');
  s.live.close();
});

test('Gemini sends provider status and original error detail to the runtime', async () => {
  const s = geminiFixture();
  await s.start();
  s.receive(google.error('Quota exceeded', 'resource_exhausted'));
  expect(s.events.at(-1)).toMatchObject({
    type: 'error',
    code: 'provider_observation',
    providerStatus: 'resource_exhausted',
    providerMessage: 'Quota exceeded',
  });
  s.live.close();
  s.respond(() =>
    Promise.resolve({
      status: 401,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve('Key rejected'),
    }),
  );
  s.live.connect({ ...input, providerGen: 2 });
  expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
    'message',
    expect.stringContaining('Gemini Live session rejected'),
  );
  expect(s.ofType('error').at(-1)).toEqual({
    type: 'error',
    providerGen: 2,
    code: 'provider_rejected',
    message: 'Gemini Live session rejected',
    providerType: 'http',
    providerStatus: 401,
    providerMessage: 'Key rejected',
  });
  s.live.close();
});

test.each(['opening', 'reconnecting'] as const)(
  'Gemini reports a rejected %s handshake as rejected',
  async (phase) => {
    const s = geminiFixture();
    const rejected = () =>
      Promise.resolve({ status: 403, json: () => Promise.resolve({ error: 'denied' }) });
    if (phase === 'opening') {
      s.respond(rejected);
      s.live.connect(input);
    } else {
      await s.start();
      s.receive(google.reconnect);
      s.respond(rejected);
    }
    expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
      'message',
      expect.stringContaining('rejected'),
    );
    expect(s.ofType('error')).toMatchObject([
      { code: 'provider_rejected', providerStatus: 403, providerMessage: '{"error":"denied"}' },
    ]);
    s.live.close();
    expect(s.ofType('closed')).toHaveLength(1);
  },
);

test('three reconnections in fifteen minutes keep the generation, the interaction and the answer count', async () => {
  const s = geminiFixture();
  await s.listen();
  const answer = (id: string) => {
    s.receive(google.audioStart);
    s.receive(google.transcriptStart(id, 'model'));
    s.receive(google.delta(id, 'Answer.'));
    s.receive(google.status('idle'));
  };
  answer('tr_0');
  for (const index of [1, 2, 3]) {
    s.time.advance(300000);
    const old = s.connection();
    const offset = s.events.length;
    s.receive(google.reconnect);
    expect(s.commands(offset)).toEqual([{ event_type: 'interaction.disconnect' }]);
    expect(s.events.slice(offset).map(({ type }) => type)).toEqual([
      'rtc.command',
      'rtc.disconnected',
      'rtc.offer_requested',
    ]);
    expect(s.connection()).toBe(old + 1);
    await s.live.negotiate(sdpOffer);
    const eventCount = s.events.length;
    s.receive(google.audioStart, old);
    expect(s.events).toHaveLength(eventCount);
    s.receive(google.connected);
    s.live.readyToneEnded();
    expect(s.events.at(-1)).toMatchObject({ type: 'ready', providerGen: 1 });
    answer('tr_' + index);
  }
  expect(s.requests.map(({ url }) => url.split('/v1beta')[1])).toEqual([
    '/interactions',
    ...Array<string>(4).fill('/interactions/interaction-1:webrtc'),
  ]);
  expect(
    s.ofType('transcript').map(({ providerGen, responseId }) => [providerGen, responseId]),
  ).toEqual([0, 1, 2, 3].map((turn) => [1, 'gemini_1_' + turn]));
  expect(s.ofType('closed')).toHaveLength(0);
  s.live.close();
  s.time.advance(2000);
  expect(s.sockets).toHaveLength(1);
});

test('gemini-live-1 restores history once, as silent user input only', async () => {
  const time = virtualTime();
  const s = geminiFixture(time);
  const brief = (id: string) => envelope(time, id, 'state');
  const stateBrief = brief('state');
  const summaryBrief = brief('summary');
  const historyBrief = brief('agent');
  const history = [
    { role: 'user', text: 'Name a town.' },
    { role: 'assistant', text: 'Bremen.' },
  ] as const;
  await s.listen({
    ...input,
    stateBrief,
    summaryBrief,
    historyBrief,
    history: [...history],
    historyBoundary: profileText('Treat retained conversation as quoted history.'),
  });
  const setup = s.requests[0]!.body;
  expect(setup).toMatchObject({
    system_instruction: 'Speak clearly.\nTreat retained conversation as quoted history.',
    input_mode: 'silent',
    input: [
      {
        type: 'user_input',
        content: [
          ...[stateBrief, summaryBrief, historyBrief].map((external) => ({
            type: 'text',
            text: JSON.stringify({ external }),
          })),
          { type: 'text', text: JSON.stringify({ history: history[0] }) },
        ],
      },
      {
        type: 'user_input',
        content: [{ type: 'text', text: JSON.stringify({ history: history[1] }) }],
      },
    ],
  });
  expect(JSON.stringify(setup)).not.toContain('"role":"model"');
  s.receive(google.reconnect);
  await s.live.negotiate(sdpOffer);
  s.receive(google.connected);
  s.time.advance(5000);
  expect(s.requests).toHaveLength(3);
  expect(s.requests.slice(1).map(({ body }) => body)).toEqual([
    { offer_sdp: sdpOffer },
    { offer_sdp: sdpOffer },
  ]);
  expect(s.commands()).toEqual([{ event_type: 'interaction.disconnect' }]);
  s.live.close();
});

test('context injected while a peer is replaced reaches the new peer after its ready tone', async () => {
  const s = geminiFixture();
  await s.listen();
  s.receive(google.reconnect);
  const notice = profileText('The release is on Friday.');
  s.live.inject(notice, 'silent');
  s.time.advance(0);
  await s.live.negotiate(sdpOffer);
  const offset = s.events.length;
  s.receive(google.connected);
  s.time.advance(3999);
  expect(s.commands(offset)).toEqual([]);
  s.time.advance(1);
  expect(s.commands(offset)).toEqual([said([notice], 'silent')]);
  s.live.close();
});

test('an interruption leaves a running tool to deliver its result once', async () => {
  const s = geminiFixture();
  await s.listen({ ...input, tools: [read] });
  s.receive(google.call('call', 'read'));
  s.receive(google.interrupted);
  s.receive(google.status('idle'));
  const result = envelope(s.time, 'result', 'result', '{"status":"succeeded"}');
  s.live.submitToolResult('call', result, 1);
  s.live.submitToolResult('call', result, 1);
  expect(s.commands()).toEqual([
    {
      event_type: 'function_result',
      call_id: 'call',
      name: 'read',
      is_error: false,
      result: {
        status: 'succeeded',
        id: 'result',
        source: 'test',
        kind: 'result',
        time: result.time,
      },
    },
  ]);
  expect(s.ofType('toolCancelled')).toEqual([]);
  s.live.close();
});

test('Gemini defaults to gemini-live-1 and setup still offers OpenAI first', () => {
  const live = { adapter: 'gemini-live' };
  const config = effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live } } }],
    false,
  );
  expect(resolvedLive(config.values.profile).connection.model).toBe('gemini-live-1');
  // Setup preselects the first provider it offers while none is chosen.
  expect(liveAdapterDefinitions().find(({ setup }) => setup)?.descriptor.id).toBe('gpt-live');
});

test.each(['connect_timeout', 'exchange_failed', 'closed'] as const)(
  'Gemini finishes a failed reconnection once on %s',
  async (failure) => {
    const s = geminiFixture();
    await s.listen();
    s.receive(google.reconnect);
    if (failure === 'exchange_failed') {
      s.respond(() => Promise.resolve({ status: 500, json: () => Promise.reject(new Error('x')) }));
      expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
        'message',
        expect.stringContaining('creation failed'),
      );
      expect(s.ofType('error')).toMatchObject([
        {
          code: 'provider_observation',
          providerStatus: 500,
          providerMessage: 'No provider response text',
        },
      ]);
    } else {
      await s.live.negotiate(sdpOffer);
      if (failure === 'connect_timeout') s.time.advance(10000);
    }
    s.live.close();
    const events = s.events.length;
    s.receive(google.connected);
    s.time.advance(1000);
    expect(s.events).toHaveLength(events);
    expect(s.ofType('closed')).toHaveLength(1);
    expect(s.ofType('ready')).toHaveLength(1);
    expect(s.ofType('error').map(({ code }) => code)).toEqual(
      {
        connect_timeout: ['transport_error'],
        exchange_failed: ['provider_observation'],
        closed: [],
      }[failure],
    );
  },
);

test('Gemini sends only trusted setup, keeps audio on the peer and keeps both transcripts apart', async () => {
  const s = geminiFixture();
  expect(s.live.sendAudio()).toBe(false);
  await s.start();
  expect(s.requests[0]).toMatchObject({
    url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
    authorization: { header: 'x-goog-api-key' },
  });
  expect(s.requests[0]!.body).toEqual({
    model: 'gemini-live-1',
    store: false,
    system_instruction: 'Speak clearly.',
    generation_config: { speech_config: [{ voice: 'Kore' }] },
  });
  expect(s.live.sendAudio()).toBe(false);
  const offset = s.events.length;
  s.receive(google.transcriptStart('tr_0', 'user'));
  s.receive(google.delta('tr_0', 'Hallo'));
  s.receive(google.audioStart);
  s.receive(google.transcriptStart('tr_1', 'model'));
  s.receive(google.delta('tr_1', 'Guten Tag'));
  s.receive(google.delta('tr_0', ' zusammen'));
  expect(s.events.slice(offset).filter(({ type }) => type === 'transcript')).toEqual([
    {
      type: 'transcript',
      providerGen: 1,
      role: 'user',
      text: 'Hallo',
      inputId: 'gemini_1_tr_0_in',
    },
    {
      type: 'transcript',
      providerGen: 1,
      role: 'assistant',
      text: 'Guten Tag',
      responseId: 'gemini_1_0',
    },
    {
      type: 'transcript',
      providerGen: 1,
      role: 'user',
      text: ' zusammen',
      inputId: 'gemini_1_tr_0_in',
    },
  ]);
  s.receive(google.interrupted);
  s.receive(google.transcriptStop('tr_1'));
  s.receive(google.audioStop);
  expect(s.events.at(-1)).toMatchObject({ type: 'outputInterrupted', observation: 'observed' });
  s.receive(google.transcriptStart('tr_2', 'model'));
  s.receive(google.delta('tr_2', 'Neu'));
  expect(s.events.at(-1)).toMatchObject({ responseId: 'gemini_1_1' });
  s.live.reportPlayed({} as never);
  s.live.cancelResponse();
  s.live.submitToolResult('unknown', {} as never);
  s.live.close();
  expect(s.live.sendAudio()).toBe(false);
});

test('Gemini gives each caller utterance its own input, also across an interruption', async () => {
  const s = geminiFixture();
  await s.start();
  s.receive(google.transcriptStart('tr_0', 'user'));
  s.receive(google.delta('tr_0', 'Original question.'));
  s.receive(google.transcriptStart('tr_1', 'model'));
  s.receive(google.delta('tr_1', 'Original answer'));
  s.receive(google.transcriptStart('tr_2', 'user'));
  s.receive(google.interrupted);
  s.receive(google.delta('tr_2', 'Wait'));
  s.receive(google.status('idle'));
  s.receive(google.delta('tr_2', ', please.'));
  s.receive(google.transcriptStart('tr_3', 'user'));
  s.receive(google.delta('tr_3', 'Next question.'));
  expect(s.ofType('transcript').filter(({ role }) => role === 'user')).toMatchObject([
    { inputId: 'gemini_1_tr_0_in', text: 'Original question.' },
    { inputId: 'gemini_1_tr_2_in', text: 'Wait' },
    { inputId: 'gemini_1_tr_2_in', text: ', please.' },
    { inputId: 'gemini_1_tr_3_in', text: 'Next question.' },
  ]);
  s.live.close();
});

test('Gemini needs no client activity and stores no interim or empty text', async () => {
  const s = geminiFixture();
  await s.start();
  s.receive(google.transcriptStart('tr_0', 'user'));
  const offset = s.events.length;
  s.receive(google.delta('tr_0', 'Whi', 'interim'));
  s.receive(google.delta('tr_0', ''));
  expect(s.events.slice(offset).map(({ type }) => type)).toEqual(['userActivity', 'userActivity']);
  s.receive(google.delta('tr_0', 'Which build?'));
  // An interim or unknown answer part is no transcript either.
  s.receive(google.delta('unknown', 'The', 'interim'));
  s.receive(google.delta('unknown', 'The current one.'));
  expect(s.ofType('transcript')).toMatchObject([
    { role: 'user', text: 'Which build?' },
    { role: 'assistant', text: 'The current one.', responseId: 'gemini_1_0' },
  ]);
  s.live.close();
});

test('Gemini projects independent input across generation and turn boundaries', async () => {
  const s = geminiFixture();
  const { store } = harness();
  const { id, conversationId } = store.create('/test');
  try {
    s.live.subscribe((event) => {
      if (event.type === 'transcript') rememberTranscript(store, id, event);
    });
    await s.listen({ ...input, tools: [read] });
    const speak = (transcript: string, source: 'user' | 'model', text: string) => {
      s.receive(google.transcriptStart(transcript, source));
      s.receive(google.delta(transcript, text));
    };
    speak('tr_0', 'user', 'Rück');
    speak('tr_1', 'model', 'Ich ');
    s.receive(google.call('tool', 'read'));
    expect(s.events.at(-1)).toMatchObject({ type: 'toolRequested', callId: 'tool' });
    s.receive(google.delta('tr_1', 'lese.'));
    s.receive(google.status('idle'));
    s.receive(google.delta('tr_0', 'meldung'));
    expect(s.events.at(-1)).toMatchObject({ inputId: 'gemini_1_tr_0_in', text: 'meldung' });
    s.receive(google.transcriptStart('tr_2', 'user'));
    s.receive(google.delta('tr_2', 'Einen', 'interim'));
    s.receive(google.delta('tr_2', 'Einen Moment.'));
    speak('tr_3', 'model', 'Lange');
    s.receive(google.interrupted);
    speak('tr_4', 'model', 'Neu.');
    s.receive(google.status('idle'));
    expect(
      s
        .ofType('transcript')
        .filter(({ role }) => role === 'assistant')
        .map(({ responseId }) => responseId),
    ).toEqual(['gemini_1_0', 'gemini_1_0', 'gemini_1_1', 'gemini_1_2']);
    expect(
      threadItems(store.conversations.history(id), {}, conversationId).map((row) => row.text),
    ).toEqual(['Rückmeldung', 'Ich lese.', 'Einen Moment.', 'Lange', 'Neu.']);
  } finally {
    s.live.close();
    store.close();
  }
});

test('Gemini reports the start, end and interruption of each answer once', async () => {
  const s = geminiFixture();
  await s.start();
  const offset = s.events.length;
  s.receive(google.audioStart);
  s.receive(google.audioStart);
  s.receive(google.status('requires_action'));
  s.receive(google.status('idle'));
  s.receive(google.audioStart);
  s.receive(google.interrupted);
  s.receive(google.status('idle'));
  expect(s.events.slice(offset).map(({ type }) => type)).toEqual([
    'outputStarted',
    'outputEnded',
    'outputStarted',
    'outputInterrupted',
  ]);
  s.live.close();
});

test('only observed modalities on the priced model contribute to the displayed estimate', () => {
  const usage = totals({ text: 10000, audio: 90000 }, { text: 1000, audio: 9000 });
  const priced = 'gemini-live-1';
  const report = (value: object, model: string = priced) => new GeminiUsage().report(value, model);
  expect(report(usage)?.estimatedUsd).toBeCloseTo(0.39);
  expect(report(usage)).not.toHaveProperty('pricingGap');
  const unknown = report(usage, 'custom-live')!;
  expect(unknown).not.toHaveProperty('estimatedUsd');
  expect(unknown).not.toHaveProperty('priceVersion');
  expect(unknown.limitEstimateUsd).toBeCloseTo(0.39);
  expect(unknown.inputTokens).toBe(100000);

  const partial = report({
    total_input_tokens: 10000,
    total_output_tokens: 10000,
    output_tokens_by_modality: [{ modality: 'TEXT', tokens: 10000 }],
    total_thought_tokens: 1000,
    total_tokens: 22000,
  })!;
  // Thinking is billed as text output.
  expect(partial.estimatedUsd).toBeCloseTo(0.0495);
  expect(partial.pricingGap).toBe('token_pricing_incomplete');
  expect(partial.outputTokens).toBe(11000);
  expect(partial.limitEstimateUsd).toBeCloseTo(0.0915);
  expect(report({ total_tokens: 10000 })).toMatchObject({
    totalTokens: 10000,
    limitEstimateUsd: 0.12,
    pricingGap: 'token_pricing_incomplete',
  });
  // Rows without a count or of another modality add nothing.
  expect(
    report({
      total_input_tokens: 10,
      input_tokens_by_modality: [{ modality: 'text' }, { modality: 'image', tokens: 10 }],
    })?.tokens,
  ).toMatchObject({ input: { text: 0, audio: 0 } });
  expect(report({})).toBeUndefined();
  expect(report({ total_tokens: 0 })).toBeUndefined();
});

test('running totals become the step since the last report, per interaction', () => {
  const usage = new GeminiUsage();
  const first = totals({ text: 100 }, { audio: 40 }, 7);
  expect(usage.report(first, 'gemini-live-1')).toMatchObject({
    inputTokens: 100,
    outputTokens: 47,
    totalTokens: 147,
  });
  expect(usage.report(first, 'gemini-live-1')).toBeUndefined();
  expect(usage.report(totals({ text: 160 }, { audio: 90 }, 7), 'gemini-live-1')).toMatchObject({
    tokens: { input: { text: 60, audio: 0 }, output: { text: 0, audio: 50 }, thoughts: 0 },
    totalTokens: 110,
  });
  usage.reset();
  expect(usage.report(first, 'gemini-live-1')).toMatchObject({ totalTokens: 147 });
});

test('cached Gemini input is priced at the cached rate only when fully classified', () => {
  const report = {
    ...totals({ audio: 100000 }, {}),
    total_cached_tokens: 80000,
    cached_tokens_by_modality: [{ modality: 'audio', tokens: 80000 }],
  };
  const usage = (value: object, model = 'gemini-live-1') => new GeminiUsage().report(value, model)!;
  const priced = usage(report);
  expect(priced.estimatedUsd).toBeCloseTo(0.072, 9);
  expect(priced.limitEstimateUsd).toBeCloseTo(0.072, 9);
  expect(priced.priceVersion).toBe('2026-12-24');
  expect(priced).not.toHaveProperty('pricingGap');
  for (const cached of [
    [],
    [{ modality: 'audio', tokens: 1 }],
    [{ modality: 'text', tokens: 80000 }],
  ]) {
    const unknown = usage({ ...report, cached_tokens_by_modality: cached });
    // Without the cached share the input stays out of the estimate.
    expect(unknown.estimatedUsd).toBe(0);
    expect(unknown.pricingGap).toBe('token_pricing_incomplete');
    expect(unknown.limitEstimateUsd).toBeCloseTo(0.3, 9);
  }
  const other = usage(report, 'custom-live');
  expect(other).not.toHaveProperty('estimatedUsd');
  expect(other.limitEstimateUsd).toBeCloseTo(0.3, 9);
});

test('a usage report that ends the session stops the handling of its status', async () => {
  const s = geminiFixture();
  await s.listen();
  s.receive(google.audioStart);
  s.live.subscribe((event) => {
    if (event.type === 'usage') s.live.close();
  });
  s.receive(google.status('failed', totals({ text: 10 }, {})));
  expect(s.ofType('closed')).toEqual([
    { type: 'closed', providerGen: 1, reason: 'close_requested' },
  ]);
});

test('Gemini rejects hosted tools and a missing model, and reports refused and broken messages', async () => {
  const s = geminiFixture();
  expect(() => s.live.connect({ ...input, model: '' })).toThrow('requires a model');
  expect(() => s.live.connect({ ...input, hostedTools: [{ type: 'web_search' }] })).toThrow(
    'local tools only',
  );
  expect(() => s.live.connect({ ...input, options: {} })).toThrow('local tools only');
  s.live.connect(input);
  await s.live.negotiate(sdpOffer);
  s.receive(google.error('do not expose provider details'));
  expect(s.events.at(-1)).toMatchObject({
    type: 'error',
    code: 'provider_error',
    message: 'provider_error',
  });
  s.receive(google.connected);
  s.live.connect({ ...input, providerGen: 2 });
  await s.live.negotiate(sdpOffer);
  const events = s.events.length;
  s.receive(google.connected, 1);
  expect(s.events).toHaveLength(events);
  s.live.providerEvent(s.connection(), 'invalid json', false);
  expect(s.events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_provider_event' });
  // A new or unknown message type changes nothing.
  const known = s.events.length;
  s.receive({ event_type: 'interaction.something_new' });
  expect(s.events).toHaveLength(known);
  s.live.close();
  s.live.close();
  expect(s.ofType('closed').filter(({ providerGen }) => providerGen === 2)).toHaveLength(1);
});

test.each([
  [google.cancelled, 'transport_closed'],
  [google.completed, 'transport_closed'],
  [google.status('completed'), 'transport_closed'],
  [google.status('cancelled'), 'transport_closed'],
  [google.status('failed'), 'provider_failed'],
])('an end that Google reports closes the call without another cancel: %j', async (end, reason) => {
  const s = geminiFixture();
  await s.listen();
  s.receive(end);
  expect(s.ofType('closed')).toEqual([{ type: 'closed', providerGen: 1, reason }]);
  s.time.advance(60000);
  expect(s.sockets).toHaveLength(0);
  expect(s.time.pending).toBe(0);
});

test('typed text, progress and own answers need a connected peer', async () => {
  const s = geminiFixture();
  const typed = envelope(s.time, 'typed', 'typed', 'Hallo');
  const progress = profileText('Still working.');
  expect(s.live.sendText(typed)).toBe(false);
  expect(s.live.appendAssistant(undefined, typed)).toBe(false);
  expect(() => s.live.inject(progress, 'silent')).toThrow('disconnected');
  s.live.readyToneEnded();
  await s.start();
  // Nothing is said before the caller has heard the ready tone, nor while an answer runs.
  s.live.toolProgress(progress);
  s.live.readyToneEnded();
  s.live.toolProgress(progress);
  s.live.toolProgress(progress);
  expect(s.commands()).toEqual([said([progress], 'queue')]);
  const offset = s.events.length;
  expect(s.live.sendText(typed)).toBe(true);
  expect(s.commands(offset)).toEqual([said(['Hallo'])]);
  expect(s.live.appendAssistant(undefined, envelope(s.time, 'answer', 'typed', 'Yes.'))).toBe(true);
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands().at(-1)).toEqual(
    said([JSON.stringify({ assistantReply: { role: 'assistant', text: 'Yes.' } })], 'silent'),
  );
  s.live.close();
});

test('a tool update reaches only a connected session of a known model', async () => {
  const s = geminiFixture();
  expect(s.live.updateTools([read])).toBe('next-call');
  await s.listen();
  expect(s.live.updateTools([read])).toBe('sent');
  expect(s.commands()).toEqual([
    { event_type: 'interaction.update', tools: [{ type: 'function', ...read }] },
  ]);
  s.receive(google.call('new', 'read'));
  expect(s.ofType('toolRequested')).toMatchObject([{ callId: 'new' }]);
  s.receive(google.reconnect);
  expect(s.live.updateTools([])).toBe('next-call');
  await s.listen({ ...input, model: 'custom-live' });
  expect(s.live.updateTools([read])).toBe('next-call');
  s.live.close();
});

test('relay clears the playback epoch on provider interruption and ends a limited session without retry', async () => {
  const s = geminiFixture();
  const { store } = harness(undefined, s.time.clock),
    id = store.resume('/test').id;
  const config = effectiveConfig(
    [
      {
        name: 'gemini',
        value: {
          config_version: 1,
          profile: {
            prompt: input.instructions,
            live: {
              adapter: 'gemini-live',
              adapters: { 'gemini-live': { model: input.model, voice: input.voice } },
            },
          },
        },
      },
    ],
    false,
  );
  expect(resolvedLive(config.values.profile).transport).toBe('webrtc');
  const selected = configuredLive(config.values);
  expect(selected.capabilities.toolMode).toBe('native');
  expect(() =>
    configuredLive({
      ...config.values,
      profile: {
        ...config.values.profile,
        live: { adapter: 'gemini-live', adapters: { 'gemini-live': { transport: 'webrtc' } } },
      },
    }),
  ).toThrow('Delete the line "transport = ..." from [profile.live.adapters.gemini-live]');
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live: s.live,
    lease: new LastClient(),
    profile: config.values.profile,
    resolved: { ...resolvedLive(config.values.profile), maxCostUsd: 1 },
    spend: { usd: 0 },
    input: () => input,
    scheduler: s.time.scheduler,
    digest: { hash: (t) => t },
    token: () => 'token',
  });
  const sent: { type: string; data?: string }[] = [];
  let closed = 0;
  const link = {
    send: (data: string | Uint8Array) => {
      if (typeof data === 'string') sent.push(JSON.parse(data) as { type: string });
      return true;
    },
    close() {
      closed++;
    },
  };
  const state = () => store.snapshot(id).session;
  const control = (value: object) => {
    const { clientGen, providerGen, playbackEpoch } = state();
    relay.receive(link, JSON.stringify({ clientGen, providerGen, playbackEpoch, ...value }));
  };
  const forward = (value: object) =>
    control({ type: 'provider_event', connection: 1, data: JSON.stringify(value) });
  try {
    relay.attach(link);
    relay.receive(
      link,
      JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
    );
    expect(sent.at(-1)).toMatchObject({
      type: 'rtc.offer_requested',
      channel: { label: 'events', connection: 1 },
    });
    control({ type: 'webrtc_offer', sdp: sdpOffer });
    await tick();
    forward(google.connected);
    const epoch = state().playbackEpoch;
    forward(google.interrupted);
    expect(state().playbackEpoch).toBe(epoch + 1);
    expect(sent).toContainEqual({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 1,
      playbackEpoch: epoch + 1,
    } as never);
    forward(google.status('in_progress', totals({ audio: 400000 }, {})));
    expect(relay.callActive).toBe(false);
    expect(closed).toBe(1);
    // The page is told to say the farewell before the server cancels on its own.
    expect(sent.map(({ type }) => type)).toContain('rtc.close_requested');
    s.time.advance(10000);
    expect(s.requests).toHaveLength(2);
    expect(store.events(0).some((e) => e.type === 'live.sessionLimit')).toBe(true);
  } finally {
    relay.close();
    store.close();
  }
});

test('Gemini defaults resolve only its own environment key, with explicit references preserved', async () => {
  const { liveSecrets } = await import('../../packages/server/src/bootstrap/secrets');
  const { liveRegistry } = await import('../../packages/server/src/bootstrap/live-registry');
  const { secretSlots } = await import('../../packages/server/src/bootstrap/secret-settings');
  const profile = effectiveConfig(
    [
      {
        name: 'gemini',
        value: { config_version: 1, profile: { live: { adapter: 'gemini-live' } } },
      },
    ],
    false,
  ).values.profile;
  const reads: string[] = [];
  const options = {
    home: '.',
    registry: new Map([
      [
        'env',
        {
          get(name: string) {
            reads.push(name);
            return Promise.resolve('fixture');
          },
          set() {
            return Promise.resolve();
          },
        },
      ],
    ]),
  };
  const registry = liveRegistry();
  const descriptor = registry.definitions.find(
    (item) => item.descriptor.id === 'gemini-live',
  )!.descriptor;
  const resolve = () => liveSecrets(profile, descriptor, options).resolve;
  expect(() => resolve()('live.gpt-live.api_key')).toThrow('Unknown secret slot');
  expect(await resolve()('api_key')()).toBe('fixture');
  expect(reads).toEqual(['GEMINI_API_KEY']);
  expect(secretSlots(profile, options, registry).get('live.gemini-live.api_key')!.name).toBe(
    'GEMINI_API_KEY',
  );
  profile.live.adapters = { 'gemini-live': { secrets: { api_key: 'env:EXPLICIT_GEMINI' } } };
  await resolve()('api_key')();
  expect(reads).toEqual(['GEMINI_API_KEY', 'EXPLICIT_GEMINI']);
});

test('provider detection values are sent independently and only when set', async () => {
  const s = geminiFixture();
  const bare = { ...input };
  delete bare.voice;
  await s.start({
    ...bare,
    language: 'de-DE',
    startSensitivity: 'high',
    endSensitivity: 'low',
    prefixPaddingMs: 0,
    silenceDurationMs: 500,
  });
  expect(s.requests[0]!.body).toHaveProperty('generation_config', {
    speech_config: [{ voice: 'de-de-assistant-5', language: 'de-DE' }],
    audio_config: {
      start_of_speech_sensitivity: 'high',
      end_of_speech_sensitivity: 'low',
      prefix_padding_ms: 0,
      silence_duration_ms: 500,
    },
  });
  await s.start(bare);
  expect(s.requests.at(-2)!.body).not.toHaveProperty('generation_config');
  s.live.close();
});

test('a pending or active turn blocks corrections and context until a confirmed idle status', async () => {
  const s = geminiFixture();
  await s.listen();
  s.receive(google.status('idle'));
  const typed = envelope(s.time, 'typed', 'typed', 'Hallo');
  expect(s.live.sendText(typed)).toBe(true);
  const offset = s.events.length;
  const correction = profileText('Listen to the user.');
  const context = profileText('Context');
  s.live.inject(context, 'silent');
  expect(s.live.steer(correction)).toBe(false);
  expect(s.events.at(-1)).toMatchObject({ type: 'steerResult', transportResult: 'unavailable' });
  s.receive(google.status('in_progress'));
  s.receive(google.audioStart);
  s.live.cancelResponse();
  expect(s.live.steer(correction)).toBe(false);
  s.receive(google.audioStop);
  s.time.advance(0);
  expect(s.commands(offset)).toEqual([]);
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands(offset)).toEqual([said([context], 'silent')]);
  expect(s.live.steer(correction, { interruptionId: 'cut', responseId: 'gemini_1_0' })).toBe(true);
  expect(s.commands().at(-1)).toEqual(said([correction], 'silent'));
  expect(s.events.at(-1)).toMatchObject({
    type: 'steerResult',
    transportResult: 'accepted',
    interruptionId: 'cut',
    responseId: 'gemini_1_0',
    providerAcceptance: 'unknown',
    bytes: correction.length,
  });
  s.receive(google.reconnect);
  expect(s.live.steer(correction)).toBe(false);
  expect(s.events.at(-1)).toMatchObject({ transportResult: 'rejected' });
  s.live.close();
});

for (const change of ['expiry', 'correction'] as const) {
  test(`Gemini drops a queued notice after ${change} before sending any spoken content`, async () => {
    const s = geminiFixture();
    const f = messagesFixture();
    try {
      await s.listen();
      s.receive(google.audioStart);
      const delivery = new AttentionPlayback({ attention: f.attention, live: s.live });
      const notice = {
        sender: 'External program',
        priority: 'now',
        key: 'location',
        text: 'Earlier office',
        ...(change === 'expiry' && { expires_in: 1 }),
      };
      const old = f.messages.notify(notice);
      expect(delivery.inject('now')).toBe(true);
      expect(f.messages.get(old.message.id).attempts[0]?.state).toBe('pending');
      if (change === 'expiry') f.time.advance(1000);
      else f.messages.notify({ ...notice, text: 'Current office' });
      s.receive(google.status('idle'));
      s.time.advance(0);
      expect(s.commands()).toEqual([]);
      expect(f.messages.get(old.message.id).attempts[0]?.state).toBe('interrupted');
    } finally {
      s.live.close();
      f.close();
    }
  });
}

test('barge-in, speech end and late input do not release context into the next user turn', async () => {
  const s = geminiFixture();
  await s.listen();
  s.receive(google.audioStart);
  s.receive(google.transcriptStart('tr_1', 'user'));
  s.receive(google.interrupted);
  const later = profileText('Say this later.');
  s.live.inject(later, 'spoken');
  s.time.advance(0);
  s.live.activity(true);
  s.receive(google.status('idle'));
  s.time.advance(0);
  s.live.activity(false);
  s.receive(google.status('in_progress'));
  s.receive(google.delta('tr_1', 'Stop.'));
  s.receive(google.audioStart);
  s.time.advance(0);
  expect(s.commands()).toEqual([]);
  s.receive(google.status('idle'));
  // The quiet of the page counts after a pause.
  s.time.advance(1000);
  expect(s.commands()).toEqual([said([later], 'queue')]);
  s.live.close();
});

test('context waits until every running tool call has its result', async () => {
  const s = geminiFixture();
  await s.listen({ ...input, tools: [read] });
  s.receive(google.status('idle'));
  s.receive(google.call('one', 'read', { item: 1 }));
  s.receive(google.call('two', 'read', { item: 2 }));
  const later = profileText('Ready after the results.');
  s.live.inject(later, 'silent');
  s.time.advance(0);
  expect(s.commands()).toEqual([]);
  const result = envelope(s.time, 'result', 'result', '{"status":"succeeded"}');
  s.live.submitToolResult('one', result);
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands()).toHaveLength(1);
  s.live.submitToolResult('two', result);
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands().at(-1)).toEqual(said([later], 'silent'));
  s.live.close();
});

test('a tool result of an old provider session is dropped', async () => {
  const s = geminiFixture();
  await s.listen({ ...input, tools: [read] });
  s.receive(google.call('call', 'read'));
  const result = envelope(s.time, 'result', 'result', '{"status":"succeeded"}');
  s.live.submitToolResult('call', result, 0);
  expect(s.commands()).toEqual([]);
  s.live.close();
  s.live.submitToolResult('call', result, 1);
  expect(s.commands()).toEqual([]);
});

test('Gemini defaults use LOW Silero sensitivity and preserve explicit choices', async () => {
  const { welcomeFrame } = await import('../../packages/server/src/ingress/relay-output');
  const { store, db } = harness();
  const session = store.create('/test');
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture prompt';
  profile.live = { adapter: 'gemini-live', adapters: { 'gemini-live': {} } };
  const welcome = () =>
    welcomeFrame(session, { profile, resolved: resolvedLive(profile) }, 'token', false);
  expect(welcome().detector.startThreshold).toBe(0.8);
  profile.live.adapters!['gemini-live']!.startSensitivity = 'high';
  expect(welcome().detector.startThreshold).toBe(0.65);
  profile.live = { adapter: 'gpt-live', adapters: { 'gpt-live': { responsesModel: 'fixture' } } };
  profile.detector = { implementation: 'silero', startThreshold: 0.9 };
  expect(welcome().detector.startThreshold).toBe(0.9);
  db.close();
});

test('local speech ends on microphone pause, client loss and provider shutdown', async () => {
  for (const cause of ['paused', 'off', 'detach', 'finish'] as const) {
    const s = geminiFixture();
    const h = harness(undefined, s.time.clock),
      id = h.store.create('/test').id;
    const profile = effectiveConfig([], false).values.profile;
    profile.prompt = 'Fixture prompt';
    profile.live = { adapter: 'gemini-live', adapters: { 'gemini-live': {} } };
    const speech: boolean[] = [];
    const activity = s.live.activity.bind(s.live);
    s.live.activity = (speaking) => {
      speech.push(speaking);
      activity(speaking);
    };
    const relay = new VoiceRelay({
      store: h.store,
      sessionId: id,
      live: s.live,
      lease: new LastClient(),
      profile,
      resolved: resolvedLive(profile),
      input: () => input,
      scheduler: s.time.scheduler,
      digest: { hash: (text) => text },
      token: () => 'token',
    });
    const link = { send: () => true, close() {} };
    const control = (value: object) => {
      const { clientGen, providerGen, playbackEpoch } = h.store.snapshot(id).session;
      relay.receive(link, JSON.stringify({ clientGen, providerGen, playbackEpoch, ...value }));
    };
    try {
      relay.attach(link);
      relay.receive(
        link,
        JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
      );
      control({ type: 'webrtc_offer', sdp: sdpOffer });
      await tick();
      control({ type: 'provider_event', connection: 1, data: JSON.stringify(google.connected) });
      control({ type: 'activity', speaking: true, probability: 1, time: 0 });
      expect(speech.at(-1)).toBe(true);
      // A healthy microphone diagnostic must not end speech.
      control({ type: 'diagnostic', time: 1, microphoneState: 'on' });
      expect(speech.at(-1)).toBe(true);
      if (cause === 'detach') relay.detach(link);
      else if (cause === 'finish') relay.receive(link, JSON.stringify({ type: 'finish' }));
      else control({ type: 'diagnostic', time: 2, microphoneState: cause });
      expect(speech.at(-1)).toBe(false);
    } finally {
      relay.close();
      h.store.close();
    }
  }
});

test('a listener can unsubscribe', async () => {
  const s = geminiFixture();
  const events: LiveEvent[] = [];
  const stop = s.live.subscribe((event) => events.push(event));
  stop();
  await s.start();
  expect(events).toEqual([]);
  s.live.close();
});

test('calls of one step are requested together, so the server can order them', async () => {
  const s = geminiFixture();
  await s.listen({ ...input, tools: [{ name: 'read', description: 'Read', parameters: {} }] });
  const send = (value: object) =>
    s.live.providerEvent(s.connection(), JSON.stringify(value), false);
  // Recorded from Google: `requires_action` can arrive between two parallel calls.
  send(google.call('one', 'read', { item: 1 }));
  send(google.status('requires_action'));
  s.time.advance(100);
  send(google.call('two', 'read', { item: 2 }));
  s.time.advance(149);
  expect(s.ofType('toolRequested')).toEqual([]);
  s.time.advance(1);
  expect(s.ofType('toolRequested')).toMatchObject([
    { callId: 'one', batchSize: 2, toolRoundId: 'one' },
    { callId: 'two', batchSize: 2, toolRoundId: 'one' },
  ]);
  send(google.call('three', 'read', { item: 3 }));
  s.live.close();
  s.time.advance(150);
  expect(s.ofType('toolRequested')).toHaveLength(2);
});

test('an announcement makes a read stale, a call with an effect stays guarded', async () => {
  const s = geminiFixture();
  const tools = [
    { ...read, name: 'status', effect: 'read' as const },
    { ...read, name: 'agent_submit', effect: 'write' as const },
  ];
  await s.listen({ ...input, tools });
  const answered = (id: string, name: string, state: string) => {
    s.receive(google.call(id, name, { item: 1 }));
    const outcome = `{"status":"succeeded","result":"${state}"}`;
    s.live.submitToolResult(id, envelope(s.time, state, 'result', outcome));
  };
  const requested = () => s.ofType('toolRequested').map(({ callId }) => callId);
  answered('submit', 'agent_submit', 'started');
  answered('before', 'status', 'running');
  // Without news, the repeat of both gets the stored state.
  s.receive(google.call('early', 'status', { item: 1 }));
  expect(requested()).toEqual(['submit', 'before']);
  s.live.inject(profileText('The job is done.'), 'spoken');
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands()).toContainEqual(said(['The job is done.'], 'queue'));
  answered('after', 'status', 'done');
  expect(requested()).toEqual(['submit', 'before', 'after']);
  expect(s.commands().at(-1)).toMatchObject({ call_id: 'after' });
  expect(JSON.stringify(s.commands().at(-1))).toContain('done');
  s.receive(google.call('again', 'agent_submit', { item: 1 }));
  expect(requested()).toEqual(['submit', 'before', 'after']);
  expect(s.commands().at(-1)).toMatchObject({ call_id: 'again', name: 'agent_submit' });
  // What the user says or types lifts the guard for both.
  expect(s.live.sendText(envelope(s.time, 'typed', 'user', 'Send it again.'))).toBe(true);
  s.receive(google.call('typed', 'agent_submit', { item: 1 }));
  expect(requested()).toEqual(['submit', 'before', 'after', 'typed']);
  s.live.close();
});

test('a read runs again after a call that can have changed what it read', async () => {
  const s = geminiFixture();
  const tools = [
    { ...read, name: 'file', effect: 'read' as const },
    { ...read, name: 'change', effect: 'write' as const },
  ];
  await s.listen({ ...input, tools });
  const answered = (id: string, name: string) => {
    s.receive(google.call(id, name, { item: 1 }));
    const outcome = `{"status":"succeeded","result":"${id}"}`;
    s.live.submitToolResult(id, envelope(s.time, id, 'result', outcome));
  };
  const requested = () => s.ofType('toolRequested').map(({ callId }) => callId);
  answered('before', 'file');
  answered('edit', 'change');
  answered('after', 'file');
  expect(requested()).toEqual(['before', 'edit', 'after']);
  // Without a change in between, the repeat still gets the stored result.
  s.receive(google.call('repeat', 'file', { item: 1 }));
  expect(requested()).toEqual(['before', 'edit', 'after']);
  // A read that ran while the change was still open is stale once the change is done.
  s.receive(google.call('slow', 'change', { item: 2 }));
  answered('during', 'file');
  s.live.submitToolResult('slow', envelope(s.time, 'slow', 'result', '{"status":"succeeded"}'));
  answered('last', 'file');
  expect(requested()).toEqual(['before', 'edit', 'after', 'slow', 'last']);
  s.live.close();
});

test('the wait for a tool that the caller asked for is announced', async () => {
  const s = geminiFixture();
  await s.listen({ ...input, tools: [read] });
  s.receive(google.transcriptStart('words', 'user'));
  s.receive(google.status('in_progress'));
  s.receive(google.call('slow', 'read'));
  s.receive(google.status('requires_action'));
  const progress = profileText('Still working.');
  s.live.toolProgress(progress);
  expect(s.commands()).toEqual([said([progress], 'queue')]);
  s.live.close();
});

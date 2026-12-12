import { expect, test } from 'bun:test';
import { effectiveConfig, internalEnvelope, profileText } from '@ovh/core';
import { GptLive, webRtcSession } from '@ovh/live';
import { configuredLive } from '../live/configured-adapter';
import { compactMcpCatalog } from '../../packages/tools/src/mcp-limits';
import type { LiveEvent, LiveSocketEvents } from '@ovh/core/contracts';
import { startup } from '../../packages/live/src/protocol';
import { startupContext } from '../../packages/live/src/gpt-context';
import { countAppendTokens, fitsAppend } from '../../packages/live/src/gpt-injection';
import { restoration } from '../../packages/server/src/ingress/summary-context';
import { voiceContext } from '../../packages/server/src/ingress/voice-context';
import { fixture } from './relay-fixture';

const connection = {
  providerGen: 1,
  instructions: profileText('trusted'),
  model: 'test',
  voice: 'test',
  backendModel: 'test',
};

test('300 full history turns and long UTF-8 messages survive GPT WebRTC startup', () => {
  const history = Array.from({ length: 300 }, (_, i) => ({
    role: 'user' as const,
    text: `turn ${i} ` + 'ä😀'.repeat(100),
  }));
  const session = webRtcSession({ ...connection, history }) as {
    input: { role: string; content: { text: string }[] }[];
  };
  expect(session.input.map((item) => item.content[0]!.text)).toEqual(
    history.map((item) => item.text),
  );
});

test('startup context overflow keeps recent history and reports omitted messages', () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    role: 'user' as const,
    text: `turn ${i}: ` + 'ä😀'.repeat(50),
  }));
  const input = {
    ...connection,
    history,
    historyBoundary: profileText('Wait for a new question.'),
    stateBrief: profileText('Current state'),
    historyBrief: internalEnvelope({
      id: 'large-result',
      time: '2026-12-12T00:00:00Z',
      text: 'result ä😀'.repeat(1000),
    }),
  };
  const limit = 900;
  const { event, used, omitted } = startupContext(input, limit);
  const texts = event.session.input.map((item) => item.content[0]!.text);
  expect(texts[0]).toContain('did not fit');
  expect(texts[1]).toBe('Current state');
  expect(texts.at(-2)).toBe(history.at(-1)!.text);
  expect(texts.at(-1)).toBe(input.historyBoundary);
  expect(texts).not.toContain(history[0]!.text);
  expect(texts).not.toContain(input.historyBrief.text);
  const fullTurns = history.filter((turn) => texts.includes(turn.text));
  expect(omitted).toBe(history.length - fullTurns.length + 1);
  expect(used).toBeLessThanOrEqual(limit);
  expect(countAppendTokens(JSON.stringify(event))).toBeLessThanOrEqual(limit);
  expect(() => startupContext(input, 1)).toThrow('setup exceeds');
});

test('startup below model rollover preserves the bridge headroom even at 95 percent input', () => {
  const window = 1000;
  const input = {
    ...connection,
    history: [{ role: 'user' as const, text: ' apple'.repeat(880) + ' current question' }],
  };
  const full = countAppendTokens(JSON.stringify(startup(input)));
  expect(full).toBeGreaterThan(900);
  expect(full).toBeLessThan(window);
  const { event, used, omitted } = startupContext(input, window);
  expect(used).toBeLessThanOrEqual(850);
  expect(countAppendTokens(JSON.stringify(event))).toBeLessThanOrEqual(850);
  expect(event.session.input[0]!.content[0]!.text).toContain('did not fit');
  expect(event.session.input.at(-1)!.content[0]!.text).toEndWith('current question');
  expect(omitted).toBe(1);
  expect(startupContext({ ...input, contextRenewalRatio: 0.8 }, window).used).toBeLessThanOrEqual(
    800,
  );
});

test('a long recent turn uses the remaining startup window without splitting Unicode', () => {
  const text = 'ä😀 '.repeat(1000) + 'recent question';
  const limit = 500;
  const { event, used, omitted } = startupContext(
    {
      ...connection,
      history: [{ role: 'user', text }],
    },
    limit,
  );
  const suffix = event.session.input.at(-1)!.content[0]!.text;
  expect(suffix).toEndWith('recent question');
  expect(suffix.length).toBeLessThan(text.length);
  expect(text.endsWith(suffix)).toBe(true);
  expect(suffix).not.toContain('\uFFFD');
  expect(omitted).toBe(1);
  expect(used).toBeLessThanOrEqual(limit);
  expect(countAppendTokens(JSON.stringify(event))).toBeLessThanOrEqual(limit);
});

test('restoration includes full durable transcript and agent results', () => {
  const f = fixture();
  const id = f.state().id;
  const text = 'ä😀'.repeat(6000);
  f.store.transcript(id, { role: 'user', text, origin: 'voice', hearing: 'received' });
  f.store.transcript(id, { role: 'agent', text, origin: 'agent', hearing: 'uncertain' });
  const result = restoration(f.store, id, effectiveConfig([], false).values.profile);
  expect(result.history).toEqual([{ role: 'user', text }]);
  expect(JSON.parse(result.historyBrief!.text)).toEqual({ agentResults: [{ text }] });
  expect(JSON.parse(voiceContext(f.store, id).text)).toMatchObject({
    tasks: [],
    requests: [],
    messages: [],
    calls: [],
  });
  f.done();
});

test('GPT-Live accepts 500 content tokens in a single append and splits 501', () => {
  const part = ' apple'.repeat(500);
  expect(countAppendTokens(part)).toBe(500);
  expect(fitsAppend(part)).toBe(true);
  expect(fitsAppend(part + ' apple')).toBe(false);
});

test('live appends preserve Unicode and refuse the whole update if the remaining window is too small', () => {
  const frames: { content?: string }[] = [];
  const events: LiveEvent[] = [];
  let socket!: LiveSocketEvents;
  const live = new GptLive({
    open(value) {
      socket = value;
      return {
        send: (frame) => {
          frames.push(JSON.parse(frame) as { content?: string });
          return true;
        },
        close() {},
      };
    },
  });
  live.subscribe((event) => events.push(event));
  live.connect({ ...connection, history: [] });
  socket.open();
  socket.message(JSON.stringify({ type: 'session.started' }));
  const input = internalEnvelope({
    id: 'long-state',
    time: '2026-12-12T00:00:00Z',
    text: 'ä😀"'.repeat(3000),
  });
  expect(live.inject(input, 'silent')).toBe(true);
  const contents = frames.flatMap((frame) => (frame.content ? [frame.content] : []));
  expect(contents.length).toBeGreaterThan(1);
  expect(contents.every(fitsAppend)).toBe(true);
  expect(
    contents
      .map((content) => (JSON.parse(content) as { external: { text: string } }).external.text)
      .join(''),
  ).toBe(input.text);
  socket.message(
    JSON.stringify({
      type: 'session.usage.updated',
      context_window: { used_tokens: 127_999 },
    }),
  );
  expect(live.inject(input, 'silent')).toBe(false);
  expect(frames).toHaveLength(contents.length + 1);
  expect(events.at(-1)).toMatchObject({
    type: 'contextOmitted',
    id: input.id,
    omitted: contents.length,
  });
  live.close();
});

test('catalog degradation shortens descriptions while preserving tool identities and schemas', () => {
  const schema = { type: 'object', properties: {}, required: [], additionalProperties: false };
  const catalog = compactMcpCatalog(
    Array.from({ length: 40 }, (_, i) => ({
      name: `tool_${i}`,
      description: 'ä'.repeat(2000),
      inputSchema: schema,
    })),
  );
  expect(catalog.diagnostic.shortened).toBe(40);
  expect(catalog.diagnostic.softLimitExceeded).toBe(true);
  expect(catalog.tools.every((tool) => tool.inputSchema === schema)).toBe(true);
  expect(catalog.tools[39]!.name).toBe('tool_39');
  expect(JSON.stringify(catalog.tools).length).toBeLessThan(49152);
  expect(compactMcpCatalog([{}]).diagnostic.shortened).toBe(0);
  expect(compactMcpCatalog([]).tools).toEqual([]);
});

test('profile accepts larger deliberate limits and configures both live transports', () => {
  const config = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: { 'gpt-live': { contextLimit: 256000, maxSessionSeconds: 90000 } },
            },
          },
        },
      },
    ],
    false,
  ).values;
  expect(config.profile.live.adapters?.['gpt-live']?.maxSessionSeconds).toBe(90000);
  for (const transport of ['webrtc', 'websocket'] as const) {
    const live = configuredLive({
      ...config,
      profile: {
        ...config.profile,
        prompt: 'test',
        live: {
          adapter: 'gpt-live',
          adapters: {
            'gpt-live': {
              ...config.profile.live.adapters?.['gpt-live'],
              responsesModel: 'test',
              transport,
            },
          },
        },
      },
    });
    expect(live.capabilities.contextLimit).toBe(256000);
    live.close();
  }
});

test('usage can derive context pressure from configured context capacity', () => {
  let socket!: LiveSocketEvents;
  const events: LiveEvent[] = [];
  const live = new GptLive(
    {
      open(events) {
        socket = events;
        return { send: () => true, close() {} };
      },
    },
    undefined,
    {
      duplex: 'full',
      toolMode: 'responses',
      protocolRevision: 'test',
      contextLimit: 200,
      audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
      cancel: 'unsupported',
      resume: 'unsupported',
      outputSpan: 'unknown',
    },
  );
  live.subscribe((event) => events.push(event));
  live.connect({
    instructions: profileText('test'),
    history: [],
    providerGen: 1,
    model: 'test',
    voice: 'test',
    backendModel: 'test',
  });
  socket.message(
    JSON.stringify({ type: 'session.usage.updated', context_window: { used_tokens: 100 } }),
  );
  expect(events.at(-1)).toMatchObject({ type: 'usage', contextUsageRatio: 0.5 });
  live.close();
});

test('stable ready connections reset renewal and error budgets while rapid failures stay limited', () => {
  const f = fixture({ recovery: { maxRenewals: 0, renewalMinSeconds: 0 } });
  const c = f.client();
  f.hello(c);
  f.time.advance(60000);
  f.emit({
    type: 'error',
    providerGen: f.state().providerGen,
    code: 'network',
    message: 'network',
  });
  f.time.advance(250);
  expect(f.inputs).toHaveLength(2);
  f.emit({
    type: 'error',
    providerGen: f.state().providerGen,
    code: 'network',
    message: 'network',
  });
  f.time.advance(500);
  expect(c.controls().some((event) => event.reason === 'provider_limit')).toBe(true);
  f.done();
});

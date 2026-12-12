import { expect, test } from 'bun:test';
import { compactState, compactHistory, effectiveConfig, profileText } from '@ovh/core';
import { GptLive, webRtcSession } from '@ovh/live';
import { configuredLive } from '../live/configured-adapter';
import { compactMcpCatalog } from '../../packages/tools/src/mcp-limits';
import type { LiveEvent, LiveSocketEvents } from '@ovh/core/contracts';
import { fixture } from './relay-fixture';

test('structured state preserves recent records and accounts for every omitted older entry', () => {
  const records = Array.from({ length: 300 }, (_, id) => ({ id, text: '\\"ä😀'.repeat(1000) }));
  const encoded = compactState({ tasks: records, requests: [], calls: [], messages: [] });
  const result = JSON.parse(encoded) as {
    entries: { tasks: { id: number; text: { remaining: number } }[] };
    totals: { tasks: number };
    omitted: { tasks: number };
  };
  expect(encoded.length).toBeLessThanOrEqual(8000);
  expect(result.entries.tasks.at(-1)!.id).toBe(299);
  expect(result.totals.tasks).toBe(300);
  expect(result.omitted.tasks + result.entries.tasks.length).toBe(300);
  expect(result.entries.tasks[0]!.text.remaining).toBeGreaterThan(0);
  expect(JSON.parse(compactState({ records: [null, 3, ['short', true]] }))).toMatchObject({
    entries: { records: [null, 3, ['short', true]] },
    omitted: { records: 0 },
  });
  expect(JSON.parse(compactState({}, 0))).toMatchObject({ entries: {} });
});

test('300 history turns start through WebRTC with old excerpts and current full turns', () => {
  const history = Array.from({ length: 300 }, (_, i) => ({
    role: 'user' as const,
    text: `turn ${i} ` + 'x'.repeat(200),
  }));
  const session = webRtcSession({
    ...compactHistory(history, '2026-12-12T00:00:00Z'),
    providerGen: 1,
    instructions: profileText('trusted'),
    model: 'test',
    voice: 'test',
    backendModel: 'test',
  }) as { input: { role: string; content: { text: string }[] }[] };
  expect(session.input).toHaveLength(65);
  const envelope = JSON.parse(session.input[0]!.content[0]!.text) as {
    external: { text: string; kind: string; source: string };
  };
  const compact = JSON.parse(envelope.external.text) as { messages: { text: string }[] };
  expect(envelope.external).toMatchObject({ kind: 'internal', source: 'runtime' });
  expect(compact).toMatchObject({ kind: 'conversation-history', total: 236, omitted: 136 });
  expect(compact.messages[0]!.text).toStartWith('turn 0 ');
  expect(session.input.at(-1)!.content[0]!.text).toBe(history.at(-1)!.text);
  const smaller = webRtcSession({
    ...compactHistory(history.slice(0, 70), '2026-12-12T00:00:00Z'),
    providerGen: 1,
    instructions: profileText('trusted'),
  });
  expect(JSON.stringify(smaller)).toContain('turn 0');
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
            agent_presentation: { max_chars: 20000 },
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

test('history and state excerpts preserve whole emoji at character boundaries', () => {
  const value = 'a'.repeat(399) + '😀' + 'z';
  const state = JSON.parse(compactState({ records: [value] })) as {
    entries: { records: { text: string; remaining: number }[] };
  };
  expect(state.entries.records[0]).toEqual({ text: 'a'.repeat(399), remaining: 3 });
  const history = compactHistory(
    Array.from({ length: 65 }, () => ({ role: 'user' as const, text: 'a'.repeat(79) + '😀z' })),
    '2026-12-12T00:00:00Z',
  );
  expect(history.historyBrief!.text).not.toContain('\\ud83d');
  const data = JSON.parse(history.historyBrief!.text) as {
    messages: { text: string; remaining: number }[];
  };
  expect(data.messages[0]).toMatchObject({ text: 'a'.repeat(79), remaining: 3 });
  expect(compactHistory([], '2026-12-12T00:00:00Z')).toEqual({ history: [] });
});

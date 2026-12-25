import { expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readUsage } from '@ovh/server';
import type { ConversationUsage } from '@ovh/core/contracts';
import { client, geminiPeer } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';
import { workspace, cleanup } from './mcp-helpers';
import { main } from '../../apps/cli';

test.each(['gemini-live-1', 'gemini-fixture-custom'])(
  'Gemini reports only observed usage and applies estimates only to the priced model: %s',
  async (model) => {
    const options = workspace(`
[profile]
prompt="Test profile"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="${model}"
`);
    const callbacks: (() => void)[] = [];
    const peer = geminiPeer();
    const from = new Date().toISOString();
    const runtime = start(options, { liveSockets: peer.factory });
    const window = { from, until: new Date(Date.now() + 60_000).toISOString(), offset: 0 };
    const coverageSince = readUsage(options, window).coverageSince;
    if (!coverageSince) throw new Error('Expected usage collection to be enabled');
    const range = { ...window, from: coverageSince };
    try {
      expect(readUsage(options, range).complete).toBe(true);
      await client(runtime.url, callbacks);
      const conversation = runtime.store.session(
        runtime.store.events(0)[0]!.sessionId,
      ).conversationId;
      const typed = await fetch(
        new URL(`/v1/conversations/${conversation}/messages`, runtime.url),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': 'native-usage-fixture',
          },
          body: JSON.stringify({ text: 'Count this text once' }),
        },
      );
      const { id } = (await typed.json()) as { id: string };
      expect(typed.status).toBe(200);
      const sent = () =>
        peer.inputs().some(({ texts }) => texts.join().includes('Count this text once'));
      await new Promise<void>((resolve) => {
        if (sent()) return resolve();
        const stop = runtime.store.subscribe((event) => {
          if (sent() && event.type === 'conversation.message') {
            stop();
            resolve();
          }
        });
      });
      const text = readUsage(options, range).evidence.find(({ source }) => source === 'text');
      expect(text).toMatchObject({ reference: id, requests: 1, payer: 'operator' });
      expect(text?.includedIn).toBeDefined();
      expect(text?.usd).toBeUndefined();
      peer.status('idle', {});
      const missing = readUsage(options, range);
      expect(missing.complete).toBe(false);
      const voice = missing.evidence.filter(({ source }) => source === 'voice');
      expect(voice).toHaveLength(1);
      expect(voice[0]).toMatchObject({
        gap: 'connection_usage_pending',
        model,
      });
      expect(voice[0]).not.toHaveProperty('usd');
      expect(voice[0]).not.toHaveProperty('inputTokens');
      peer.status('in_progress', {
        total_tokens: 120,
        total_input_tokens: 100,
        input_tokens_by_modality: [{ modality: 'audio', tokens: 100 }],
        total_output_tokens: 20,
        output_tokens_by_modality: [{ modality: 'audio', tokens: 20 }],
      });
      // The page forwards the report, so it arrives a moment later.
      for (let tries = 0; tries < 200; tries++) {
        if (readUsage(options, range).evidence.some(({ inputTokens }) => inputTokens === 100))
          break;
        await Bun.sleep(5);
      }
      const measured = readUsage(options, range);
      expect(measured.evidence.filter(({ source }) => source === 'voice')).toHaveLength(2);
      const sample = measured.evidence.find(({ inputTokens }) => inputTokens === 100);
      expect(sample).toMatchObject({ outputTokens: 20 });
      if (model !== 'gemini-fixture-custom') {
        expect(sample?.usd).toBeCloseTo(0.00054, 9);
        expect(sample).toMatchObject({
          estimated: true,
          priceVersion: '2026-12-24',
          priceSource: 'Google Gemini Live standard pricing',
        });
      } else {
        expect(sample).not.toHaveProperty('usd');
        expect(sample).not.toHaveProperty('priceVersion');
        expect(measured.totals.find(({ source }) => source === 'voice')?.missing).toHaveProperty(
          'amount_unavailable',
          1,
        );
      }
      const response = await fetch(new URL(`/v1/conversations/${conversation}/usage`, runtime.url));
      expect(response.status).toBe(200);
      const scoped = (await response.json()) as ConversationUsage;
      expect(scoped.costs.knownUsd).toBe(model === 'gemini-fixture-custom' ? null : 0.00054);
      expect(scoped.costs.complete).toBe(false);
      expect(scoped.costs.totals.find(({ source }) => source === 'voice')).toMatchObject({
        model,
        transport: 'webrtc',
        inputTokens: 100,
        outputTokens: 20,
      });
    } finally {
      callbacks.forEach((close) => close());
      runtime.close();
      cleanup
        .splice(0)
        .reverse()
        .forEach((close) => close());
    }
  },
);

test('a late final voice receipt keeps its original generation and reasoning remains separate after restart', async () => {
  const options = workspace(`
[profile]
prompt="Test profile"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
`);
  const callbacks: (() => void)[] = [];
  const connections: import('@ovh/core/contracts').LiveSocketEvents[] = [];
  const ports: NonNullable<Parameters<typeof start>[1]> = {
    liveSockets: {
      open(events) {
        connections.push(events);
        queueMicrotask(() => events.open());
        return {
          close() {},
          send(raw) {
            if ((JSON.parse(raw) as { type?: string }).type === 'session.start') {
              queueMicrotask(() => events.message('{"type":"session.started","session":{}}'));
            }
            return true;
          },
        };
      },
    },
  };
  let runtime = start(options, ports);
  const window = {
    from: new Date(Date.now() - 60_000).toISOString(),
    until: new Date(Date.now() + 60_000).toISOString(),
    offset: 0,
  };
  const emit = (index: number, event: object) => connections[index]!.message(JSON.stringify(event));
  const reasoning = (type: string, response: object) =>
    emit(0, {
      type: 'response.event',
      delegation_id: 'fixture-delegation',
      event: { type, response },
    });
  const conversation = runtime.store.session(runtime.store.events(0)[0]!.sessionId).conversationId;
  const scoped = async () => {
    const response = await fetch(new URL(`/v1/conversations/${conversation}/usage`, runtime.url));
    expect(response.status).toBe(200);
    return (await response.json()) as ConversationUsage;
  };
  try {
    const first = await client(runtime.url, callbacks);
    emit(0, {
      type: 'session.delegation.created',
      delegation: { id: 'fixture-delegation', target: 'responses' },
    });
    reasoning('response.created', {
      id: 'fixture-response',
      usage: { input_tokens: 7, output_tokens: 0 },
    });
    emit(0, {
      type: 'response.event',
      event: {
        type: 'response.output_item.added',
        item: { id: 'tool-1', type: 'web_search_call' },
      },
    });
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    const second = await client(runtime.url, callbacks);
    const final = { type: 'session.closed', event_id: 'closed-first', usage: { seconds: 120 } };
    connections[0]!.message('malformed after close');
    emit(0, final);
    emit(0, final);
    reasoning('response.completed', {
      id: 'fixture-response',
      model: 'gpt-6-luna',
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    reasoning('response.completed', {
      id: 'fixture-response',
      model: 'gpt-6-luna',
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    emit(1, { type: 'session.usage.updated', event_id: 'sample-new', usage: { seconds: 360 } });
    second.ws.send(JSON.stringify({ type: 'finish' }));
    await second.closed;
    emit(1, { type: 'session.closed', event_id: 'closed-new', usage: { seconds: 360 } });
    const usage = readUsage(options, window);
    expect(usage.knownUsd).toBeCloseTo(0.4000052, 8);
    expect(usage.totals.find(({ source }) => source === 'tool')).toMatchObject({
      requests: 1,
      missing: { hosted_tool_amount_unavailable: 1 },
    });
    expect(
      usage.evidence
        .filter(({ usd, source }) => usd !== undefined && source === 'voice')
        .map(({ providerGen }) => providerGen),
    ).toEqual([1, 2]);
    expect(
      usage.totals.find(({ source, model }) => source === 'reasoning' && model === 'gpt-6-luna'),
    ).toMatchObject({
      requests: 1,
      inputTokens: 7,
      outputTokens: 9,
      estimatedUsd: 0.0000052,
      missing: {},
    });
    const beforeRestart = await scoped();
    expect(beforeRestart.costs.knownUsd).toBeCloseTo(0.4000052, 8);
    expect(beforeRestart.costs.totals.find(({ source }) => source === 'voice')).toMatchObject({
      seconds: 480,
      pricedSamples: 2,
      transport: 'webrtc',
    });
    runtime.close();
    runtime = start(options, ports);
    expect(await scoped()).toEqual(beforeRestart);
    expect(readUsage(options, window)).toEqual(usage);
  } finally {
    callbacks.forEach((close) => close());
    runtime.close();
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});

test('the usage command validates its range and does not create untracked state', async () => {
  const options = workspace('');
  const range = {
    from: '2027-01-01T00:00:00+01:00',
    until: '2027-02-01T00:00:00+01:00',
    offset: 0,
  };
  try {
    expect(() => readUsage(options, { ...range, from: range.until })).toThrow('must precede');
    expect(() => readUsage(options, { ...range, offset: -1 })).toThrow('nonnegative integer');
    expect(() => readUsage(options, { ...range, from: '2027-01-01T00:00:00' })).toThrow(
      'time zone',
    );
    expect(() => readUsage(options, { ...range, until: '2027-17-01T00:00:00Z' })).toThrow(
      'time zone',
    );
    const result = Bun.spawnSync(
      [
        process.execPath,
        'apps/cli/index.ts',
        'usage',
        '--home',
        options.home,
        '--from',
        range.from,
        '--until',
        range.until,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      from: '2026-12-31T23:00:00.000Z',
      until: '2027-01-31T23:00:00.000Z',
      coverageSince: null,
      complete: false,
      evidence: [],
    });
    const out = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(() => main(['usage', '--from', range.from])).toThrow('requires --from and --until');
      await main([
        'usage',
        '--home',
        options.home,
        '--from',
        range.from,
        '--until',
        range.until,
        '--offset',
        '2',
      ]);
      expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({
        offset: 2,
        nextOffset: null,
      });
    } finally {
      out.mockRestore();
    }
    expect(existsSync(join(options.home, 'state/runtime.sqlite'))).toBe(false);
  } finally {
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});

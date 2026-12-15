import { digest } from '../../packages/server/src/platform/runtime';
import { summarySecrets } from '../../packages/server/src/bootstrap/secrets';
import { start } from '@ovh/server';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@ovh/core';
import { openDatabase } from '../../packages/server/src/platform/database';
import { summaryTransport } from '../../packages/server/src/platform/summary';
import { virtualTime } from '../unit/time';

test('summary, journal cursor and worst-case reservation survive SQLite reopen', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-'));
  const path = join(folder, 'state.sqlite');
  const time = virtualTime();
  const ids = { next: () => 'ses_00000000000000000000000001' };
  try {
    let store = new Store(openDatabase(path), time.clock, ids, { digest });
    const id = store.resume('/test').id;
    store.conversation.append(id, 'user', 'Early decision');
    const entry = store.conversation.pending(id)[0]!;
    store.conversation.save(id, entry.sequence, {
      conversation: 'Early decision',
      important: 'Who owns it?',
    });
    store.conversation.append(id, 'assistant', 'Unconfirmed output');
    expect(store.conversation.reserve(0.01, 0.01)).toBeDefined();
    store.close();
    store = new Store(openDatabase(path), time.clock, ids, { digest });
    expect(store.conversation.read(id).summary?.conversation).toContain('Early decision');
    expect(store.conversation.pending(id)).toMatchObject([
      { role: 'assistant', text: 'Unconfirmed output' },
    ]);
    expect(store.conversation.pending(id)[0]!.sequence).toBeGreaterThan(entry.sequence);
    expect(store.conversation.reserve(0.001, 0.01)).toBeUndefined();
    time.advance(3600000);
    expect(store.conversation.reserve(0.01, 0.01)).toBeDefined();
    store.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('summary HTTP consumes the named environment only in platform and obeys abort', async () => {
  let body = '',
    authorization = '';
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      body = await request.text();
      authorization = request.headers.get('authorization') ?? '';
      if (request.url.endsWith('/forbidden')) return new Response(null, { status: 401 });
      if (request.url.endsWith('/date'))
        return new Response(null, {
          status: 429,
          headers: { 'Retry-After': new Date(Date.now() + 60_000).toUTCString() },
        });
      return request.url.endsWith('/fail')
        ? new Response('private provider error', { status: 503, headers: { 'Retry-After': '37' } })
        : Response.json({ status: 'completed' });
    },
  });
  process.env['OVH_SUMMARY_TEST_KEY'] = 'nonfunctional-test-value';
  const profile = (await import('@ovh/core')).effectiveConfig([], false).values.profile;
  profile.summary = { adapter: 'responses', api_key: 'env:OVH_SUMMARY_TEST_KEY' };
  const key = summarySecrets(profile, { home: '.' }).resolve;
  try {
    const transport = summaryTransport(key, server.url.href);
    expect(await transport.send('{"model":"test"}', new AbortController().signal)).toEqual({
      status: 'completed',
    });
    expect(body).toBe('{"model":"test"}');
    expect(authorization).toBe('Bearer nonfunctional-test-value');
    const rejected = await summaryTransport(key, server.url.href + 'fail')
      .send('{}', new AbortController().signal)
      .catch((error: unknown) => error);
    expect(rejected).toMatchObject({ chargeable: false, retryable: true, retryAfterMs: 37000 });
    expect(
      summaryTransport(key, server.url.href + 'fail').send('{}', new AbortController().signal),
    ).rejects.toThrow('Summary request failed');
    const date = await summaryTransport(key, server.url.href + 'date')
      .send('{}', new AbortController().signal)
      .catch((error: unknown) => error);
    expect(date).toMatchObject({ retryable: true });
    expect((date as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(0);
    const forbidden = await summaryTransport(key, server.url.href + 'forbidden')
      .send('{}', new AbortController().signal)
      .catch((error: unknown) => error);
    expect(forbidden).toMatchObject({ retryable: false });
    expect(forbidden as object).not.toHaveProperty('retryAfterMs');
    const controller = new AbortController();
    controller.abort();
    expect(transport.send('{}', controller.signal)).rejects.toThrow();
    delete process.env['OVH_SUMMARY_TEST_KEY'];
    expect(transport.send('{}', new AbortController().signal)).rejects.toThrow('missing');
  } finally {
    delete process.env['OVH_SUMMARY_TEST_KEY'];
    await server.stop(true);
  }
});

test('standalone probe is one bounded request and its fake mode never uses credentials', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-probe-'));
  try {
    const result = Bun.spawnSync(
      [
        'bun',
        'run',
        'test:summary-live',
        '--fake',
        '--max-usd',
        '0.01',
        '--requests',
        '1',
        '--state',
        join(folder, 'probe.sqlite'),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()) as object).toMatchObject({
      fake: true,
      model: 'fake',
      summary: { important: 'Use PostgreSQL.\nWho owns the migration?\nAda\n42 servers' },
    });
    const denied = Bun.spawnSync(
      ['bun', 'run', 'test:summary-live', '--max-usd', '1', '--requests', '1'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(denied.exitCode).not.toBe(0);
    expect(denied.stderr.toString()).toContain('Require --max-usd');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('unknown summary adapters fail profile validation before state or voice resources are built', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-config-'));
  const home = join(folder, 'home');
  mkdirSync(home);
  let runtime: ReturnType<typeof start> | undefined;
  try {
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile.summary]\nadapter="unregistered"\n',
    );
    expect(() => {
      runtime = start({ cwd: folder, home, port: 0 });
    }).toThrow('Unknown conversation summarizer');
    expect(existsSync(join(home, 'state/runtime.sqlite'))).toBe(false);
  } finally {
    runtime?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('Gemini profiles use an independent OpenAI summary credential, including explicit summary environment overrides', async () => {
  const { spyOn } = await import('bun:test');
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { effectiveConfig } = await import('@ovh/core');
  const { harness } = await import('../unit/helpers');
  const saved = new Map(
    ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'OVH_SUMMARY_TEST_KEY'].map((name) => [
      name,
      process.env[name],
    ]),
  );
  process.env['GEMINI_API_KEY'] = 'fixture-gemini-only';
  process.env['OPENAI_API_KEY'] = 'fixture-openai-only';
  process.env['OVH_SUMMARY_TEST_KEY'] = 'fixture-summary-only';
  const authorizations: string[] = [];
  let requested!: () => void;
  const fetcher = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input).toBe('https://api.openai.com/v1/responses');
        authorizations.push(new Headers(init?.headers).get('authorization') ?? '');
        requested();
        return Promise.resolve(Response.json({ status: 'failed' }));
      },
      { preconnect() {} },
    ),
  );
  try {
    for (const api_key of [undefined, 'env:OVH_SUMMARY_TEST_KEY']) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = effectiveConfig([], false).values.profile;
      profile.live = {
        adapter: 'gemini-live',
        adapters: { 'gemini-live': { secrets: { api_key: 'env:GEMINI_API_KEY' } } },
      };
      profile.summary = {
        adapter: 'responses',
        debounceSeconds: 0,
        ...(api_key ? { api_key } : {}),
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(
        h.store,
        id,
        profile,
        undefined,
        summarySecrets(profile, { home: '.' }).resolve,
      )!;
      try {
        worker.transcript('user', 'Explain a refrigerator.');
        worker.start();
        await Promise.race([
          called,
          Bun.sleep(2000).then(() => {
            throw new Error('Summary transport was not called');
          }),
        ]);
      } finally {
        worker.close();
        h.store.close();
      }
    }
    expect(authorizations).toEqual(['Bearer fixture-openai-only', 'Bearer fixture-summary-only']);
    expect(authorizations).not.toContain('Bearer fixture-gemini-only');
  } finally {
    fetcher.mockRestore();
    for (const [name, old] of saved) {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    }
  }
});

test('summary and dispatcher each resolve their own credentials independently of adapter selection', async () => {
  const { spyOn } = await import('bun:test');
  const { effectiveConfig } = await import('@ovh/core');
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { requireTextModel, typedModelRoute } =
    await import('../../packages/server/src/bootstrap/typed-model');
  const { secretStore } = await import('../../packages/server/src/platform/secrets');
  const { harness } = await import('../unit/helpers');
  const { modelTurn } = await import('../model-turn');
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-credentials-'));
  const saved = new Map(
    ['OPENAI_API_KEY', 'OVH_SUMMARY_TEST_KEY'].map((name) => [name, process.env[name]]),
  );
  process.env['OPENAI_API_KEY'] = 'fixture-openai-only';
  process.env['OVH_SUMMARY_TEST_KEY'] = 'fixture-profile-only';
  await secretStore('file', { home: folder }).set('profile-key', 'fixture-profile-only');
  const authorization: string[] = [];
  let requested = () => {};
  const transport = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        authorization.push(new Headers(init?.headers).get('authorization') ?? '');
        requested();
        return Promise.resolve(Response.json({ status: 'failed' }));
      },
      { preconnect() {} },
    ),
  );
  try {
    for (const adapter of ['gpt-live', 'gemini-live']) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = {
        ...effectiveConfig([], false).values.profile,
        live: { adapter, adapters: { [adapter]: { secrets: { api_key: 'env:OPENAI_API_KEY' } } } },
        secret_store: 'file',
        dispatcher: { adapter: 'openai', model: 'test', api_key: 'env:OPENAI_API_KEY' },
        summary: { adapter: 'responses', debounceSeconds: 0, api_key: 'secret:profile-key' },
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(
        h.store,
        id,
        profile,
        undefined,
        summarySecrets(profile, { home: folder }).resolve,
      )!;
      try {
        worker.transcript('user', 'A decision.');
        worker.start();
        await Promise.race([
          called,
          Bun.sleep(2000).then(() => {
            throw new Error('Missing summary request');
          }),
        ]);
        expect(authorization.at(-1)).toBe('Bearer fixture-profile-only');
        await requireTextModel(typedModelRoute(profile, undefined, { home: folder }))
          .turn(modelTurn(), new AbortController().signal)
          .catch(() => {});
        expect(authorization.at(-1)).toBe('Bearer fixture-openai-only');
      } finally {
        worker.close();
        h.store.close();
      }
    }
  } finally {
    transport.mockRestore();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(folder, { recursive: true, force: true });
  }
});

test('summary HTTP aborts a stalled stream and lets a progressing response outlive the idle interval', async () => {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const stalled = new URL(request.url).pathname === '/stalled';
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode('{"status":'));
          if (stalled) return;
          for (let i = 0; i < 4; i++) {
            await Bun.sleep(125);
            controller.enqueue(encoder.encode(' '));
          }
          controller.enqueue(encoder.encode('"completed"}'));
          controller.close();
        },
      });
      return new Response(stream);
    },
  });
  const key = () => () => 'fixture';
  const signal = new AbortController().signal;
  try {
    const stalled = await summaryTransport(key, new URL('stalled', server.url).href, 400)
      .send('{}', signal)
      .catch((error: unknown) => error);
    expect(stalled).toBeInstanceOf(Error);
    expect(await summaryTransport(key, server.url.href, 400).send('{}', signal)).toEqual({
      status: 'completed',
    });
  } finally {
    await server.stop(true);
  }
});

test('a summary response that cannot be applied still records the measured usage', async () => {
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { effectiveConfig, usageReport } = await import('@ovh/core');
  const { harness } = await import('../unit/helpers');
  const { store, db } = harness();
  const id = store.create('/summary-usage').id;
  const profile = effectiveConfig([], false).values.profile;
  profile.summary = { adapter: 'responses', debounceSeconds: 0 };
  const worker = conversationSummary(
    store,
    id,
    profile,
    {
      send: () =>
        Promise.resolve({ status: 'failed', usage: { input_tokens: 7, output_tokens: 9 } }),
    },
    () => () => 'unused-fixture',
  )!;
  try {
    const failed = new Promise<void>((resolve) => {
      const stop = store.subscribe((event) => {
        if (event.type === 'summary.failed') {
          stop();
          resolve();
        }
      });
    });
    worker.transcript('user', 'Check the summary receipt');
    worker.start();
    await failed;
    const result = usageReport(db, {
      from: '2026-12-10T12:00:00.000Z',
      until: '2026-12-11T00:00:00.000Z',
      offset: 0,
    });
    expect(result.evidence).toMatchObject([
      {
        source: 'summary',
        payer: 'operator',
        inputTokens: 7,
        outputTokens: 9,
        requests: 1,
        estimated: true,
      },
    ]);
    expect(result.knownUsd).toBeCloseTo(0.0000052, 10);
    expect(store.conversation.read(id).summary).toBeUndefined();
  } finally {
    worker.close();
    store.close();
  }
});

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
    let store = new Store(openDatabase(path), time.clock, ids);
    const id = store.resume('/test').id;
    store.conversation.append(id, 'user', 'Early decision');
    const entry = store.conversation.pending(id)[0]!;
    store.conversation.save(id, entry.sequence, {
      topics: [],
      decisions: ['Early decision'],
      openPoints: ['Who owns it?'],
      names: [],
      numbers: [],
    });
    store.conversation.append(id, 'assistant', 'Unconfirmed output');
    expect(store.conversation.reserve(0.01, 0.01)).toBeDefined();
    store.close();
    store = new Store(openDatabase(path), time.clock, ids);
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
      return request.url.endsWith('/fail')
        ? new Response('private provider error', { status: 503 })
        : Response.json({ status: 'completed' });
    },
  });
  process.env['OVH_SUMMARY_TEST_KEY'] = 'nonfunctional-test-value';
  try {
    const transport = summaryTransport('OVH_SUMMARY_TEST_KEY', server.url.href);
    expect(await transport.send('{"model":"test"}', new AbortController().signal)).toEqual({
      status: 'completed',
    });
    expect(body).toBe('{"model":"test"}');
    expect(authorization).toBe('Bearer nonfunctional-test-value');
    const rejected = await summaryTransport('OVH_SUMMARY_TEST_KEY', server.url.href + 'fail')
      .send('{}', new AbortController().signal)
      .catch((error: unknown) => error);
    expect(rejected).toMatchObject({ chargeable: false });
    expect(
      summaryTransport('OVH_SUMMARY_TEST_KEY', server.url.href + 'fail').send(
        '{}',
        new AbortController().signal,
      ),
    ).rejects.toThrow('Summary request failed');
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
    for (const api_key_env of [undefined, 'OVH_SUMMARY_TEST_KEY']) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = effectiveConfig([], false).values.profile;
      profile.live = { adapter: 'gemini-live', transport: 'websocket' };
      profile.api_key_env = 'GEMINI_API_KEY';
      profile.summary = {
        adapter: 'responses',
        debounceSeconds: 0,
        ...(api_key_env ? { api_key_env } : {}),
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(h.store, id, profile, undefined, () =>
        Promise.resolve('fixture-gemini-only'),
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

test('GPT profile credentials remain effective for summaries and the text dispatcher, while Gemini text uses OpenAI', async () => {
  const { spyOn } = await import('bun:test');
  const { effectiveConfig } = await import('@ovh/core');
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { typedModel } = await import('../../packages/server/src/bootstrap/typed-model');
  const { profileSecrets } = await import('../../packages/server/src/bootstrap/secrets');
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
  const selections: Partial<import('@ovh/core/contracts').RuntimeConfig['profile']>[] = [
    { api_key: 'secret:profile-key', secret_store: 'file' },
    { credentials: { api_key: { name: 'profile-key', store: 'file' } } },
    { api_key_env: 'OVH_SUMMARY_TEST_KEY' },
    { api_key: 'env:OVH_SUMMARY_TEST_KEY' },
  ];
  try {
    for (const fields of selections) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = {
        ...effectiveConfig([], false).values.profile,
        ...fields,
        live: { adapter: 'gpt-live' },
        dispatcher_model: 'test',
        summary: { adapter: 'responses', debounceSeconds: 0 },
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(
        h.store,
        id,
        profile,
        undefined,
        profileSecrets(profile, { home: folder }).key,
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
        await typedModel(profile, { home: folder })
          .turn(modelTurn(), new AbortController().signal)
          .catch(() => {});
        expect(authorization.at(-1)).toBe('Bearer fixture-profile-only');
      } finally {
        worker.close();
        h.store.close();
      }
    }
    const before = authorization.length;
    await typedModel(
      {
        ...effectiveConfig([], false).values.profile,
        live: { adapter: 'gemini-live' },
        dispatcher_model: 'test',
        api_key: 'secret:profile-key',
        secret_store: 'file',
      },
      { home: folder },
    )
      .turn(modelTurn(), new AbortController().signal)
      .catch(() => {});
    expect(authorization.length).toBe(before + 1);
    expect(authorization.at(-1)).toBe('Bearer fixture-openai-only');
  } finally {
    transport.mockRestore();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(folder, { recursive: true, force: true });
  }
});

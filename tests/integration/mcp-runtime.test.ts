import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { mcpRuntime, codexConfigPath } from '../../packages/server/src/platform/mcp-runtime';
import { cleanup, workspace, put } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('platform grant files handle unusual names and corruption, and callback accepts only loopback with required parameters', async () => {
  const opts = workspace();
  const runtime = mcpRuntime(opts.cwd, join(opts.home, 'state'));
  expect(codexConfigPath()).toEndWith('/.codex/config.toml'); // path resolution only, never read it
  expect(runtime.readGrant('../odd/server')).toBeUndefined();
  runtime.writeGrant('../odd/server', { test: true });
  expect(runtime.readGrant('../odd/server')).toEqual({ test: true });
  const files = readdirSync(join(opts.home, 'state/oauth'));
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^[a-f0-9]+\.json$/);
  expect(readFileSync(join(opts.home, 'state/oauth', files[0]!), 'utf8')).toBe('{"test":true}');
  put(join(opts.home, 'state/oauth', files[0]!), '{');
  expect(() => runtime.readGrant('../odd/server')).toThrow('OAuth store is unreadable');
  expect(() =>
    runtime.callback('https://example.com/callback', () => Promise.resolve(false), 'fixture'),
  ).toThrow('loopback');
  const calls: string[][] = [];
  const callback = runtime.callback(
    'http://127.0.0.1:0/callback',
    (code, state) => {
      calls.push([code, state]);
      return Promise.resolve(true);
    },
    'fixture',
  );
  cleanup.push(() => callback.close());
  expect((await fetch(new URL('/other', callback.url))).status).toBe(404);
  expect((await fetch(callback.url)).status).toBe(200);
  expect(calls).toEqual([['', '']]);
  expect(
    runtime.environment(['OVH_ENV_MISSING_FIXTURE'])['OVH_ENV_MISSING_FIXTURE'],
  ).toBeUndefined();
});

test('HTTP body budgets cover streamed chunks, empty responses and consumer cancellation', async () => {
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/empty') return new Response(null, { status: 204 });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(32));
          },
        }),
      );
    },
  });
  cleanup.push(() => {
    void listener.stop(true);
  });
  const opts = workspace();
  const runtime = mcpRuntime(opts.cwd, join(opts.home, 'state'));
  expect((await runtime.fetch(new URL('/empty', listener.url))).status).toBe(204);
  const small = await runtime.fetch(listener.url, {}, { timeoutMs: 1000, maxBytes: 16 });
  expect(small.url).toBe(listener.url.href);
  expect(small.arrayBuffer()).rejects.toThrow('MCP message byte limit');
  const cancelled = await runtime.fetch(
    listener.url,
    { signal: new AbortController().signal },
    { timeoutMs: 1000, maxBytes: 64 },
  );
  await cancelled.body!.cancel();
});

test('native MCP and model fetch disable the hidden five-minute timer and retain user abort', async () => {
  const { mcpFetch } = await import('../../packages/server/src/platform/mcp-http');
  const { modelAccess } = await import('../../packages/server/src/platform/model');
  const observed: {
    timeout: boolean | number | undefined;
    signal: AbortSignal | null | undefined;
  }[] = [];
  const fixtureFetch = Object.assign(
    (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const supplied = init as (RequestInit & { timeout?: boolean | number }) | undefined;
      observed.push({ timeout: supplied?.timeout, signal: supplied?.signal });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('user aborted')), {
          once: true,
        });
      });
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const mock = spyOn(globalThis, 'fetch').mockImplementation(fixtureFetch);
  const controller = new AbortController();
  try {
    const pending = Promise.allSettled([
      mcpFetch(
        'https://example.com/mcp',
        { signal: controller.signal },
        { timeoutMs: 1800000, maxBytes: 1024 },
      ),
      modelAccess({ adapter: 'openai-compatible', model: 'fixture' }, { home: '.' }).http(
        'https://example.com/model',
        { signal: controller.signal },
      ),
    ]);
    expect(observed.map((request) => request.timeout)).toEqual([false, false]);
    expect(observed.every((request) => request.signal?.aborted === false)).toBe(true);
    controller.abort();
    expect((await pending).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(observed.every((request) => request.signal?.aborted)).toBe(true);
  } finally {
    mock.mockRestore();
  }
});

test('MCP fetch bounds headers and stalled bodies and lets chunk progress or zero keep a request alive', async () => {
  const release = Promise.withResolvers<void>();
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/headers') {
        await release.promise;
        return new Response('late');
      }
      if (path === '/slow') {
        await Bun.sleep(220);
        return new Response('no deadline');
      }
      if (path === '/stalled')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('partial'));
            },
          }),
        );
      return new Response(
        new ReadableStream({
          async start(controller) {
            for (let index = 0; index < 4; index++) {
              controller.enqueue(new TextEncoder().encode('part'));
              await Bun.sleep(65);
            }
            controller.close();
          },
        }),
      );
    },
  });
  cleanup.push(() => {
    release.resolve();
    void listener.stop(true);
  });
  const opts = workspace();
  const runtime = mcpRuntime(opts.cwd, join(opts.home, 'state'));
  const limits = { timeoutMs: 200, maxBytes: 1024 };
  const outcomes = await Promise.allSettled([
    runtime.fetch(new URL('/headers', listener.url), { method: 'DELETE' }, limits),
    runtime
      .fetch(new URL('/stalled', listener.url), {}, limits)
      .then((response) => response.text()),
    runtime
      .fetch(new URL('/slow', listener.url), {}, { ...limits, timeoutMs: 0 })
      .then((response) => response.text()),
    runtime.fetch(new URL('/chunks', listener.url), {}, limits).then((response) => response.text()),
  ]);
  expect(outcomes[0]?.status).toBe('rejected');
  expect(outcomes[1]?.status).toBe('rejected');
  expect(outcomes[2]).toEqual({ status: 'fulfilled', value: 'no deadline' });
  expect(outcomes[3]).toEqual({ status: 'fulfilled', value: 'partpartpartpart' });
});

test('grant locks wait until the owner exits and permit cancellation while waiting', async () => {
  const options = workspace();
  const state = join(options.home, 'state');
  const rt = mcpRuntime(options.cwd, state);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = AbortSignal.timeout(1000);
  const owner = rt.withGrantLock('shared', deadline, () => {
    entered.resolve();
    return release.promise;
  });
  await entered.promise;
  try {
    const waiting = rt.withGrantLock('shared', AbortSignal.timeout(5), () =>
      Promise.resolve('late'),
    );
    expect(waiting).rejects.toThrow('timed out');
    await waiting.catch(() => {});
    expect(
      await rt.withGrantLock('different', deadline, () => Promise.resolve('independent')),
    ).toBe('independent');
  } finally {
    release.resolve();
    await owner;
  }
  expect(await rt.withGrantLock('shared', deadline, () => Promise.resolve('available'))).toBe(
    'available',
  );
  put(
    join(state, 'oauth-locks', `${rt.digest.hash('damaged')}.sqlite`),
    'fixture is not a database',
  );
  expect(rt.withGrantLock('damaged', deadline, () => Promise.resolve('unused'))).rejects.toThrow();
});

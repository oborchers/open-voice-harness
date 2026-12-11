import { afterEach, expect, test } from 'bun:test';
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
    runtime.callback('https://example.com/callback', () => Promise.resolve(false)),
  ).toThrow('loopback');
  const calls: string[][] = [];
  const callback = runtime.callback('http://127.0.0.1:0/callback', (code, state) => {
    calls.push([code, state]);
    return Promise.resolve(true);
  });
  cleanup.push(() => callback.close());
  expect((await fetch(new URL('/other', callback.url))).status).toBe(404);
  expect((await fetch(callback.url)).status).toBe(204);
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
  expect(small.arrayBuffer()).rejects.toThrow('MCP response byte limit');
  const cancelled = await runtime.fetch(
    listener.url,
    { signal: new AbortController().signal },
    { timeoutMs: 1000, maxBytes: 64 },
  );
  await cancelled.body!.cancel();
});

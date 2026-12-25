import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { McpSettings } from '@ovh/core/contracts';
import { report } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('a settings status check leaves its own evidence in the conversation log without failing the report', async () => {
  const peer = httpPeer();
  const options = workspace();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.reachable]
transport="http"
url="${peer.url}"
[servers.refused]
transport="http"
url="http://127.0.0.1:1/mcp"`,
  );
  const app = start(options);
  cleanup.push(() => app.close());
  // The load at the start has its own evidence, which is not part of the status check.
  const failed = () =>
    app.store
      .events(0)
      .some(({ data }) => (data as { state?: string } | null)?.state === 'unavailable');
  for (let tries = 0; !(failed() && app.mcp.catalog('reachable')) && tries < 500; tries++)
    await Bun.sleep(5);
  const before = app.store.events(0).filter(({ type }) => type === 'mcp.observation').length;

  const response = await fetch(new URL('/v1/settings/mcp', app.url));
  expect(response.status).toBe(200);
  const settings = (await response.json()) as McpSettings;
  expect(settings.servers.map(({ name, status }) => [name, status])).toEqual([
    ['reachable', 'ok'],
    ['refused', 'error'],
  ]);

  const seen = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .slice(before)
    .map(({ data }) => data as Record<string, string>);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every(({ origin }) => origin === 'probe')).toBe(true);
  const reasons = (server: string) =>
    seen.filter((event) => event['server'] === server).map((event) => event['reason']);
  expect(reasons('reachable')).toEqual(['connecting', 'connected', 'client_closed']);
  expect(reasons('refused').slice(0, 2)).toEqual(['connecting', expect.any(String) as string]);
  expect(
    seen.find((event) => event['server'] === 'refused' && event['state'] === 'unavailable'),
  ).toMatchObject({ previousState: 'idle', phase: 'connect', origin: 'probe' });

  const sessionId = app.store.events(0).find(({ type }) => type === 'mcp.observation')!.sessionId;
  // A probe that lost a ready connection is still no failure of the conversation.
  app.store.recordEvent(sessionId, 'mcp.observation', {
    server: 'reachable',
    transport: 'http',
    previousState: 'ready',
    state: 'unavailable',
    phase: 'transport',
    reason: 'connection_closed',
    origin: 'probe',
  });

  const result = report(options);
  expect(result.status).toBe('PASS');
  expect(result.findings).toEqual([]);
  // Only the load at the start reports the refused server, not the status check.
  expect(result.information.filter(({ check }) => check === 'mcp_initial_state')).toHaveLength(1);
  const stored = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(({ seq }) => seq);
  const shown = result.timeline.filter(({ type }) => type === 'mcp.observation');
  expect(shown.map(({ seq }) => seq)).toEqual(stored);
  expect(shown.length).toBeGreaterThan(seen.length);
  expect(shown.filter(({ observations }) => observations['origin'] === 'probe')).toHaveLength(
    seen.length + 1,
  );
  expect(result.sessionId).toBe(sessionId);
});

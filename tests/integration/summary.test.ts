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

import { grantFixtureMessages } from '../fixtures/message-access';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, trust, configuration } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { ConversationSelection, Snapshot, Session, PublicConfig } from '@ovh/core/contracts';
import { parseEvent } from '@ovh/core';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-runtime-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  const home = join(root, 'global');
  mkdirSync(cwd);
  mkdirSync(home);
  return { root, cwd, home, port: 0 };
}
function launch(options = setup()) {
  const runtime = start(options);
  cleanup.push(() => runtime.close());
  return runtime;
}
async function read<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
const body = (kind: string, key = 'key') => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ kind }),
});
async function streamEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let text = '';
  while (!text.includes('\ndata: ')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('Stream ended before event');
    text += new TextDecoder().decode(chunk.value);
  }
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return parseEvent(JSON.parse(data!.slice(6)));
}

test('real listener replays across disconnect and restart with exactly one idempotent effect', async () => {
  const options = setup();
  let runtime = start(options);
  const first = await read<Snapshot>(await fetch(runtime.url + 'v1/session'));
  const response = await fetch(runtime.url + `v1/events?after=${first.watermark}`);
  const reader = response.body!.getReader();
  const attach = body('client');
  const results = await Promise.all([
    fetch(runtime.url + 'v1/session/connections', attach),
    fetch(runtime.url + 'v1/session/connections', attach),
  ]);
  expect(await read<Session>(results[0])).toEqual(await read<Session>(results[1]));
  const event = await streamEvent(reader);
  expect(event.seq).toBe(first.watermark + 1);
  await reader.cancel();
  await fetch(runtime.url + 'v1/session/connections', body('provider', 'provider'));
  const before = await read<Snapshot>(await fetch(runtime.url + 'v1/session'));
  runtime.close();
  runtime = start(options);
  cleanup.push(() => runtime.close());
  expect(await read<Session>(await fetch(runtime.url + 'v1/session/connections', attach))).toEqual({
    ...before.session,
    providerGen: 0,
  });
  const replay = await fetch(runtime.url + 'v1/events?after=0', {
    headers: { 'Last-Event-ID': String(event.seq) },
  });
  const replayReader = replay.body!.getReader();
  expect((await streamEvent(replayReader)).seq).toBe(event.seq + 1);
  await replayReader.cancel();
  expect(runtime.store.events(0).map((e) => e.type)).toEqual([
    'session.created',
    'server.started',
    'connection.client',
    'connection.provider',
    'server.stopped',
    'server.started',
  ]);
  expect(statSync(join(options.home, 'state/runtime.sqlite')).mode & 0o777).toBe(0o600);
  expect((await fetch(runtime.url + 'v1/session/connections', body('backend'))).status).toBe(409);
}, 10000);

test('real listener validates requests, cursors, origins, hosts and unknown routes', async () => {
  const runtime = launch();
  for (const headers of [
    { Host: 'attacker.example:7878' },
    { Origin: 'https://attacker.example' },
    { Origin: 'null' },
    { 'X-Forwarded-Host': 'example.org' },
  ]) {
    expect((await fetch(runtime.url + 'v1/session', { headers })).status).toBe(403);
  }
  expect(
    (await fetch(runtime.url + 'v1/session', { headers: { Origin: new URL(runtime.url).origin } }))
      .status,
  ).toBe(200);
  expect((await fetch(runtime.url + 'missing')).status).toBe(404);
  expect((await fetch(runtime.url + 'v1/events?after=-1')).status).toBe(400);
  expect((await fetch(runtime.url + 'v1/events?after=999999999999999999')).status).toBe(400);
  expect((await fetch(runtime.url + 'v1/session/connections', body('invalid'))).status).toBe(400);
  expect(
    (await fetch(runtime.url + 'v1/session/connections', { method: 'POST', body: 'invalid' }))
      .status,
  ).toBe(400);
  expect((await fetch(runtime.url + 'v1/session', { method: 'POST' })).status).toBe(404);
  expect((await fetch(runtime.url + 'v1/conversations', { method: 'POST' })).status).toBe(400);
  const attached = await read<Session>(
    await fetch(runtime.url + 'v1/session/connections', body('client', 'across-sessions')),
  );

  const first = await read<ConversationSelection>(
    await fetch(runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'new' },
    }),
  );
  const second = await read<ConversationSelection>(
    await fetch(runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'new' },
    }),
  );
  expect(first).toEqual(second);
  const latest = await read<ConversationSelection>(
    await fetch(runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'newer' },
    }),
  );
  expect(latest.snapshot.session.id).not.toBe(first.snapshot.session.id);
  await fetch(runtime.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'new' },
  });
  const current = await read<Snapshot>(await fetch(runtime.url + 'v1/session'));
  expect(current.session.id).toBe(latest.snapshot.session.id);
  const retriedAttach = await read<Session>(
    await fetch(runtime.url + 'v1/session/connections', body('client', 'across-sessions')),
  );
  expect(retriedAttach).toEqual(attached);
  expect((await read<Snapshot>(await fetch(runtime.url + 'v1/session'))).session.clientGen).toBe(0);

  const openapi = await read<{ paths: Record<string, object> }>(
    await fetch(runtime.url + 'v1/openapi.json'),
  );
  expect(Object.keys(openapi.paths['/v1/session']!)).toEqual(['get']);
  expect(openapi.paths['/v1/conversations']).toHaveProperty('post');
});

test('rejects unauthenticated public binds and tunnels before opening a listener', () => {
  const options = setup();
  expect(() => start({ ...options, host: '0.0.0.0' })).toThrow('Authentication');
  expect(() => start({ ...options, host: '::' })).toThrow('Authentication');
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[server]\npublic_url="https://example.org"\n',
  );
  expect(() => start(options)).toThrow('Authentication');
});

test('tokens authenticate the loopback API and bind idempotency to the credential', async () => {
  const options = setup();
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[auth]\nmode="token"\n[server]\npublic_url="https://example.org"\n',
  );
  const a = createToken(options, 'agent:a');
  const b = createToken(options, 'agent:a');
  const runtime = start({ ...options, host: '0.0.0.0' });
  cleanup.push(() => runtime.close());
  const path = '/v1/messages/notify';
  const publicUrl = `http://127.0.0.1:${new URL(runtime.url).port}${path}`;
  expect(
    (
      await fetch(publicUrl, {
        method: 'POST',
        headers: { Host: 'example.org', Authorization: `Bearer ${a}` },
      })
    ).status,
  ).toBe(404);
  const localUrl = new URL(path, runtime.apiUrl);
  expect((await fetch(localUrl, { method: 'POST' })).status).toBe(401);
  expect(
    (await fetch(localUrl, { method: 'POST', headers: { Authorization: 'Bearer invalid' } }))
      .status,
  ).toBe(401);
  const ids = [];
  for (const token of [a, b]) {
    grantFixtureMessages(options, token, runtime.messages.ports.sessionId);
    const response = await fetch(localUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': 'same-key' },
      body: JSON.stringify({ text: 'Ready', sender: 'agent:a', priority: 'silent' }),
    });
    expect(response.status).toBe(200);
    ids.push(((await response.json()) as { message: { id: string } }).message.id);
  }
  expect(ids[0]).not.toBe(ids[1]);
});

test('profile loading rejects interruption instructions beyond the encoded append bound', async () => {
  const options = setup();
  writeFileSync(
    join(options.home, 'config.toml'),
    await Bun.file(join(import.meta.dir, '../fixtures/oversize-interruption.toml')).text(),
  );
  expect(() => configuration(options)).toThrow('500 UTF-8 bytes');
});

test('effective configuration merges trusted project, selected profile, global and CLI', async () => {
  const options = setup();
  mkdirSync(join(options.home, 'profiles/test'), { recursive: true });
  mkdirSync(join(options.cwd, '.ovh/profiles/test'), { recursive: true });
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\ndefault_profile="test"\n[profile]\nprompt="Config fixture"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "global"\nvoice = "global"\nresponsesModel="test"\n',
  );
  writeFileSync(
    join(options.home, 'profiles/test/profile.toml'),
    'config_version=1\n[profile]\n[profile.live.adapters.gpt-live]\nmodel = "profile"\n',
  );
  writeFileSync(
    join(options.cwd, '.ovh/profiles/test/profile.toml'),
    'config_version=1\n[profile]\n[profile.live.adapters.gpt-live]\nvoice = "project-profile"\n',
  );
  writeFileSync(
    join(options.cwd, '.ovh/config.toml'),
    'config_version=1\n[profile]\n[profile.live.adapters.gpt-live]\nmodel = "project"\n',
  );
  const untrusted = configuration(options);
  expect(untrusted.config.values.profile.live.adapters?.['gpt-live']?.model).toBe('profile');
  expect(untrusted.config.projectTrusted).toBe(false);
  trust(options);
  trust(options);
  const runtime = launch(options);
  const effective = await read<PublicConfig>(await fetch(runtime.url + 'v1/config/effective'));
  expect(effective.values.profile.live.adapters?.['gpt-live']?.model).toBe('project');
  expect(effective.values.profile.live.adapters?.['gpt-live']?.voice).toBe('project-profile');
  expect(effective.origins['profile.live.adapters.gpt-live.model']).toBe('project');
  expect(effective.origins['profile.live.adapters.gpt-live.voice']).toBe('profile:project:test');
  expect(effective.origins['server.port']).toBe('command-line');
  expect(effective.projectTrusted).toBe(true);
  expect(() => configuration({ ...options, profile: '../../escape' })).toThrow('profile');
  expect(() => configuration({ ...options, profile: 'missing' })).toThrow('Profile not found');
  writeFileSync(join(options.cwd, '.ovh/config.toml'), 'config_version=1\nunknown=true\n');
  expect(() => configuration(options)).toThrow('configuration');
});

test('multi-event HTTP replay has no gaps or duplicate sequences after a partial cursor', async () => {
  const runtime = launch();
  const snapshot = await read<Snapshot>(await fetch(runtime.url + 'v1/session'));
  for (let i = 0; i < 20; i++) runtime.store.connect(snapshot.session.id, 'provider');
  const target = runtime.store.watermark();
  const after = snapshot.watermark + 7;
  const response = await fetch(runtime.url + `v1/events?after=${after}`);
  const reader = response.body!.getReader();
  const sequences: number[] = [];
  let buffer = '';
  try {
    while (sequences.length < target - after) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Replay ended early');
      buffer += new TextDecoder().decode(chunk.value);
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const line = frame.split('\n').find((line) => line.startsWith('data: '));
        if (line) sequences.push(parseEvent(JSON.parse(line.slice(6))).seq);
      }
    }
    expect(sequences).toEqual(
      Array.from({ length: target - after }, (_, index) => after + index + 1),
    );
  } finally {
    await reader.cancel();
  }
}, 10000);

test('a configured token replaces the previous value across server restarts', async () => {
  const options = setup();
  const key = 'OVH_CONFIGURED_TOKEN_FIXTURE';
  writeFileSync(
    join(options.home, 'config.toml'),
    `config_version=1\n[auth]\nmode="token"\ntoken_env="${key}"\n`,
  );
  const first = 'before-rotation-fixture'.repeat(2);
  const next = 'after-rotation-fixture'.repeat(2);
  const previous = process.env[key];
  try {
    process.env[key] = first;
    const endpoint = 'v1/config/effective';
    const original = start(options);
    let originalStream: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      expect(
        (await fetch(original.url + endpoint, { headers: { Authorization: `Bearer ${first}` } }))
          .status,
      ).toBe(200);
      const events = await fetch(original.url + 'v1/events', {
        headers: { Authorization: `Bearer ${first}` },
      });
      expect(events.status).toBe(200);
      originalStream = events.body!.getReader();
      expect((await originalStream.read()).done).toBe(false);
    } finally {
      original.close();
    }
    const completed = await originalStream.read().then(
      (chunk) => chunk.done,
      () => true,
    );
    expect(completed).toBe(true);
    process.env[key] = next;
    const replacement = start(options);
    try {
      expect(
        (await fetch(replacement.url + endpoint, { headers: { Authorization: `Bearer ${first}` } }))
          .status,
      ).toBe(401);
      expect(
        (await fetch(replacement.url + endpoint, { headers: { Authorization: `Bearer ${next}` } }))
          .status,
      ).toBe(200);
    } finally {
      replacement.close();
    }
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

import { answerOffers } from '../fixtures/voice-offer';
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallLimits } from '@ovh/core/contracts';
import { clock } from '../../packages/server/src/platform/runtime';
import { startTestRuntime } from '../fixtures/runtime';
import { virtualTime } from '../unit/time';

const path = '/v1/settings/call-limits';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-call-limits-'));
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.live]
adapter="fake"
[profile.live.adapters.fake]
maxSessionSeconds=12
[profile.idle]
safetyCloseAfterSeconds=30
maxCallSeconds=120
policy="active"
`,
  );
  const time = virtualTime();
  const wall = spyOn(clock, 'now').mockImplementation(time.clock.now);
  let runtime = startTestRuntime({ cwd: root, home, port: 0 }, { liveScheduler: time.scheduler });
  return {
    time,
    get store() {
      return runtime.store;
    },
    get url() {
      return runtime.url;
    },
    request(input?: object, origin = new URL(runtime.url).origin) {
      return fetch(new URL(path, runtime.url), {
        method: input === undefined ? 'GET' : 'PUT',
        headers: { Origin: origin },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
    },
    restart(cwd = root) {
      runtime.close();
      runtime = startTestRuntime({ cwd, home, port: 0 }, { liveScheduler: time.scheduler });
    },
    otherFolder() {
      const cwd = join(root, 'other');
      mkdirSync(cwd);
      return cwd;
    },
    close() {
      runtime.close();
      wall.mockRestore();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

function connect(url: string) {
  const ws = new WebSocket(new URL('/v1/audio', url).href.replace('http:', 'ws:'), 'ovh.audio.v1');
  answerOffers(ws);
  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const reasons: string[] = [];
  ws.onopen = () =>
    ws.send(JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }));
  ws.onerror = () => ready.reject(new Error('Audio socket failed'));
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;
    try {
      const event = JSON.parse(data) as { type: string; reason?: string };
      if (event.reason) reasons.push(event.reason);
      if (event.type === 'ready') ready.resolve();
    } catch (error) {
      ready.reject(error);
      ws.close();
    }
  };
  ws.onclose = () => closed.resolve();
  return { ws, ready: ready.promise, closed: closed.promise, reasons };
}

test('saving an idle deadline leaves the current call intact and ends the next call at the new deadline', async () => {
  const f = fixture();
  try {
    const first = connect(f.url);
    await first.ready;
    const initial = (await (await f.request()).json()) as CallLimits;
    expect(initial).toEqual({
      safetyCloseAfterSeconds: { seconds: 30, inheritedSeconds: 30, origin: 'global' },
      maxCallSeconds: { seconds: 120, inheritedSeconds: 120, origin: 'global' },
      scope: 'folder-profile',
      applies: 'next-call',
    });
    const saved = await f.request({ safetyCloseAfterSeconds: 4, maxCallSeconds: 0 });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      safetyCloseAfterSeconds: { seconds: 4, origin: 'browser-settings' },
      maxCallSeconds: { seconds: 0, origin: 'browser-settings' },
    });
    f.time.advance(4001);
    expect(first.ws.readyState).toBe(WebSocket.OPEN);
    expect(first.reasons).not.toContain('idle_warning');
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    const second = connect(f.url);
    await second.ready;
    f.time.advance(3999);
    expect(second.ws.readyState).toBe(WebSocket.OPEN);
    f.time.advance(1);
    await second.closed;
    expect(second.reasons).toContain('idle_warning');
    expect(second.reasons).toContain('silence_timeout');
  } finally {
    f.close();
  }
});

test('call limits survive restart, inherit in another folder, validate and reset', async () => {
  const f = fixture();
  try {
    for (const invalid of [
      { maxCallSeconds: -1 },
      { safetyCloseAfterSeconds: 86401 },
      { policy: 'auto' },
    ])
      expect((await f.request(invalid)).status).toBe(400);
    expect((await f.request({ maxCallSeconds: 1 }, 'https://other.invalid')).status).toBe(403);
    expect((await f.request({ safetyCloseAfterSeconds: 0, maxCallSeconds: 12.5 })).status).toBe(
      200,
    );
    f.restart(f.otherFolder());
    expect(await (await f.request()).json()).toMatchObject({
      safetyCloseAfterSeconds: { seconds: 30, origin: 'global' },
      maxCallSeconds: { seconds: 120, origin: 'global' },
    });
    f.restart();
    expect(await (await f.request()).json()).toMatchObject({
      safetyCloseAfterSeconds: { seconds: 0, origin: 'browser-settings' },
      maxCallSeconds: { seconds: 12.5, origin: 'browser-settings' },
    });
    expect(await (await f.request({})).json()).toMatchObject({
      safetyCloseAfterSeconds: { seconds: 30, origin: 'global' },
      maxCallSeconds: { seconds: 120, origin: 'global' },
    });
  } finally {
    f.close();
  }
});

test('the idle deadline and provider time budget end calls independently', async () => {
  const f = fixture();
  const providerLimits = () => f.store.events(0).filter(({ type }) => type === 'live.sessionLimit');
  try {
    expect((await f.request({ safetyCloseAfterSeconds: 4, maxCallSeconds: 0 })).status).toBe(200);
    const first = connect(f.url);
    await first.ready;
    f.time.advance(4000);
    await first.closed;
    expect(first.reasons).toContain('silence_timeout');
    expect(providerLimits()).toEqual([]);

    expect((await f.request({ safetyCloseAfterSeconds: 0, maxCallSeconds: 0 })).status).toBe(200);
    const second = connect(f.url);
    await second.ready;
    f.time.advance(11999);
    expect(providerLimits()).toEqual([]);
    f.time.advance(1);
    expect(providerLimits()).toHaveLength(1);
    await second.closed;
    expect(second.reasons).toContain('limit');
    expect(second.reasons).not.toContain('idle_warning');
  } finally {
    f.close();
  }
});

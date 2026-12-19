import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime } from '../fixtures/runtime';

test('HTTP diagnostic batches are scoped, validated, deduplicated and retain original sessions', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-diagnostics-'));
  const runtime = startTestRuntime({ cwd, home: cwd, port: 0 });
  try {
    const session = runtime.store.session(runtime.store.events(0)[0]!.sessionId);
    const other = runtime.store.resume('/another-folder');
    const url = new URL('/v1/browser-diagnostics', runtime.url);
    const batch = {
      id: '00000000-0000-4000-8000-000000000001',
      sessionId: session.id,
      clientGen: 1,
      events: [{ kind: 'pagehide', at: '2026-12-19T10:00:00Z', persisted: false }],
    };
    const post = (body: unknown, origin = url.origin) =>
      fetch(url, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post(batch, 'https://outside.invalid')).status).toBe(403);
    expect((await post({ ...batch, sessionId: other.id })).status).toBe(404);
    expect(
      (await post({ ...batch, events: [{ ...batch.events[0], text: 'not diagnostic' }] })).status,
    ).toBe(400);
    expect((await post({ ...batch, events: Array(33).fill(batch.events[0]) })).status).toBe(400);
    const next = runtime.store.resume(session.folder, true);
    expect(next.id).not.toBe(session.id);
    expect(await (await post(batch)).json()).toEqual({ accepted: 1 });
    expect(await (await post(batch)).json()).toEqual({ accepted: 1 });
    const events = runtime.store.events(0).filter((event) => event.type === 'browser.pagehide');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sessionId: session.id,
      source: 'diagnostic',
      data: { at: '2026-12-19T10:00:00Z', persisted: false, clientGen: 1 },
    });
    expect(runtime.store.conversations.selected(session.folder)).toBe(next.id);
    expect(
      (await post({ ...batch, events: [{ kind: 'offline', at: batch.events[0]!.at }] })).status,
    ).toBe(409);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
});

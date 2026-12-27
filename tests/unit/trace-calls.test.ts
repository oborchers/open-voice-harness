import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallStartMark, LiveEvent } from '@ovh/core/contracts';
import { trace } from '@ovh/server';
import type { CallTrace } from '../../packages/server/src/ingress/trace-call';
import { openDatabase } from '../../packages/server/src/platform/database';
import { fixture } from './relay-fixture';

/** A real relay over an on-disk database, which `ovh trace` then reads. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-trace-call-'));
  const home = join(root, 'home');
  mkdirSync(join(home, 'state'), { recursive: true });
  const path = join(home, 'state/runtime.sqlite');
  const f = fixture({}, undefined, undefined, undefined, undefined, openDatabase(path));
  const options = { home, cwd: root };
  let browser = f.client('operator');
  const control = (value: Record<string, unknown>) =>
    f.relay.receive(browser.link, JSON.stringify({ ...value, ...f.generations() }));
  const w = {
    f,
    path,
    options,
    control,
    start() {
      browser = f.client('operator');
      f.hello(browser);
      f.time.advance(100);
    },
    /** The browser drops and comes back with its resume token. */
    reconnect() {
      const welcome = browser.controls().find(({ type }) => type === 'welcome');
      f.relay.detach(browser.link);
      f.time.advance(2000);
      browser = f.client('operator');
      f.hello(browser, { resumeToken: welcome?.resumeToken, capabilities: ['resume-only'] });
      f.time.advance(100);
    },
    mark(phase: CallStartMark['phase'], sinceClickMs: number) {
      const atMs = Date.parse(f.time.clock.now());
      control({ type: 'call_start', mark: { phase, atMs, sinceClickMs } });
    },
    emit(event: LiveEvent) {
      f.time.advance(100);
      f.emit(event);
    },
    ready() {
      w.emit({ type: 'ready', providerGen: f.state().providerGen });
    },
    speaks() {
      control({ type: 'activity', speaking: true, probability: 1, time: 0 });
    },
    answers() {
      const providerGen = f.state().providerGen;
      w.emit({ type: 'transcript', providerGen, role: 'assistant', text: 'CANARY answer' });
      f.time.advance(100);
      control({ type: 'media_output', playing: true, time: 0 });
    },
    finish(startFailure?: string) {
      f.time.advance(1000);
      f.relay.receive(browser.link, JSON.stringify({ type: 'finish', startFailure }));
    },
    list: () => JSON.parse(trace(options, { calls: true, json: true })) as CallTrace[],
    read: (id: string) => JSON.parse(trace(options, { id, json: true })) as CallTrace,
    close() {
      f.done();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return w;
}

const missing = ({ firstMissing }: CallTrace) =>
  firstMissing && `${firstMissing.status}: ${firstMissing.label}`;
const happened = ({ occurrences }: CallTrace) => occurrences.map(({ what }) => what);

function healthy(w: ReturnType<typeof world>) {
  w.start();
  w.mark('microphone_opened', 400);
  w.mark('device_prepared', 900);
  w.ready();
  w.mark('provider_ready', 1800);
  w.speaks();
  w.answers();
}

test('a rejected microphone shows without any tool call', () => {
  const w = world();
  try {
    w.start();
    w.mark('click', 0);
    w.finish('microphone_blocked');
    const [call] = w.list();
    expect(missing(call!)).toBe('failed: microphone opened');
    expect(call!.stages.find(({ key }) => key === 'microphone')?.detail).toBe('microphone blocked');
    expect(happened(call!)).toContain('browser gave up the start');
    expect(call!.work).toEqual([]);
    const output = trace(w.options, { id: call!.id });
    expect(output).toContain('No tool calls in this call.');
    expect(output).toContain('browser gave up the start  [microphone_blocked]');
  } finally {
    w.close();
  }
});

test('a model that does not answer is the first gap, open and then without evidence', () => {
  const w = world();
  try {
    w.start();
    w.mark('microphone_opened', 400);
    w.mark('device_prepared', 900);
    w.ready();
    w.speaks();
    const id = w.list()[0]!.id;
    expect(missing(w.read(id))).toBe('open: model answered');
    w.finish();
    expect(missing(w.read(id))).toBe('no evidence: model answered');
    expect(w.read(id).lastProof?.label).toBe('caller speech observed');
  } finally {
    w.close();
  }
});

test.each(['transcript', 'outputActivity'] as const)(
  'an answer that shows as %s completes the call, with its times from the tap',
  (kind) => {
    const w = world();
    try {
      w.start();
      w.mark('microphone_opened', 400);
      w.mark('device_prepared', 900);
      w.ready();
      w.mark('provider_ready', 1800);
      w.speaks();
      const providerGen = w.f.state().providerGen;
      if (kind === 'transcript') w.answers();
      else {
        w.emit({ type: 'outputActivity', providerGen } as LiveEvent);
        w.control({ type: 'media_output', playing: true, time: 0 });
      }
      w.finish();
      const [call] = w.list();
      expect(missing(call!)).toBeNull();
      expect(call!.startup).toEqual({
        microphoneOpenedMs: 400,
        devicePreparedMs: 900,
        providerReadyMs: 1800,
      });
      expect(call!.provider).toBe('fake');
      expect(call!.running).toBeFalse();
      const output = trace(w.options, { calls: true });
      expect(output).toContain('0.4 s  0.9 s   1.8 s');
      expect(trace(w.options, { id: call!.id })).not.toContain('CANARY');
    } finally {
      w.close();
    }
  },
);

test('a lost and restored connection stays one call', () => {
  const w = world();
  try {
    healthy(w);
    w.reconnect();
    const calls = w.list();
    expect(calls).toHaveLength(1);
    expect(happened(calls[0]!)).toContain('browser connection lost');
    expect(happened(calls[0]!)).toContain('browser came back');
  } finally {
    w.close();
  }
});

test('two calls of one conversation keep their own events', () => {
  const w = world();
  try {
    w.start();
    w.finish('microphone_missing');
    w.f.time.advance(5000);
    healthy(w);
    w.finish();
    const [second, first] = w.list();
    expect(first!.conversationId).toBe(second!.conversationId);
    expect(missing(second!)).toBeNull();
    expect(missing(first!)).toBe('failed: microphone opened');
    expect(happened(second!)).not.toContain('browser gave up the start');
  } finally {
    w.close();
  }
});

test('a call stored before the events named it is still listed, and reading changes nothing', () => {
  const w = world();
  try {
    healthy(w);
    w.finish();
    const writer = new Database(w.path);
    writer.query(`UPDATE events SET value=json_remove(value,'$.data.callId')`).run();
    writer.close();
    const dump = () => {
      const db = new Database(w.path, { readonly: true });
      try {
        return ['events', 'records', 'conversation_calls', 'voice_state'].map((table) =>
          db.query(`SELECT * FROM ${table}`).all(),
        );
      } finally {
        db.close();
      }
    };
    const before = dump();
    const [call] = w.list();
    expect(missing(call!)).toBeNull();
    trace(w.options, { id: call!.id });
    trace(w.options, { calls: true });
    expect(dump()).toEqual(before);
  } finally {
    w.close();
  }
});

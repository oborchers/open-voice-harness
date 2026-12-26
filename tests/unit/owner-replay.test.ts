import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveConfig, parseEvent, profileText } from '@ovh/core';
import { gptLiveCapabilities } from '@ovh/live';
import { startup } from '../../packages/live/src/protocol';
import { Responses } from '../../packages/live/src/responses';
import { interruptionReport } from '../../packages/server/src/ingress/report-interruptions';
import { parseReplay } from '../replay/format';
import type { Replay } from '../replay/format';
import { fixture } from './relay-fixture';
import { rtcFixture } from './rtc-fixture';
import { startQuiet } from '../replay/start-quiet';
import { parrotInterruption, repeatedResult } from '../replay/interruption-delivery';

const files = process.env['OVH_REPLAY_FIXTURE']
  ? [process.env['OVH_REPLAY_FIXTURE']]
  : [
      'restart',
      'false-stop',
      'real-interruption',
      'hosted-search',
      'parrot-interruption',
      'repeated-result',
      'start-quiet',
    ].map((name) => join(import.meta.dir, '../fixtures/replay', `${name}.json`));
function restart(r: Replay) {
  const f = fixture({}, undefined, gptLiveCapabilities);
  try {
    let c = f.client();
    f.hello(c);
    let previous = 0;
    let restarts = 0;
    for (const e of r.events) {
      f.time.advance(e.at - previous);
      previous = e.at;
      if (e.type === 'live.transcript' && !restarts) {
        f.emit({
          type: 'transcript',
          providerGen: f.state().providerGen,
          role: e.data['role'] as 'user' | 'assistant',
          text: String(e.data['text']),
        });
      }
      if (e.type === 'live.closed') f.relay.receive(c.link, JSON.stringify({ type: 'finish' }));
      if (e.type !== 'live.ready') continue;
      const history = f.store.conversations.history(f.state().id);
      expect(history.at(-1)?.role).toBe('user');
      c = f.client();
      f.hello(c, { newStart: true });
      restarts++;
      const input = f.inputs.at(-1)!;
      const wire = startup(input) as {
        type: string;
        session: { input: { role: string; content: { text: string }[] }[] };
      };
      expect(input.history.map((item) => item.text).join('')).toEqual(
        history.map((item) => item.text).join(''),
      );
      expect(input.historyBoundary).toBe(
        profileText(effectiveConfig([], false).values.profile.strings['history_boundary']!),
      );
      expect(wire.session.input.at(-1)).toMatchObject({
        role: 'developer',
        content: [{ text: input.historyBoundary }],
      });
      expect(wire.type).toBe('session.start');
      expect(f.injected).toEqual([]);
    }
    expect(restarts).toBe(1);
    // Old assistant output is evidence of the failure, never an input to the fake provider.
    expect(
      r.events.some((e) => e.type === 'live.transcript' && e.data['role'] === 'assistant'),
    ).toBe(true);
  } finally {
    f.done();
  }
}
async function interruption(r: Replay) {
  const rtc = rtcFixture();
  const provider = fixture();
  const socket = provider.client();
  provider.hello(socket);
  await rtc.open();
  await rtc.tick(true);
  let previous = 0;
  let transcriptAt: number | undefined;
  const clears = () => rtc.controls.filter((c) => c.type === 'clear');
  try {
    for (const e of r.events) {
      rtc.time.advance(e.at - previous);
      previous = e.at;
      if (e.type === 'playback.activity') {
        const speaking = e.data['speaking'] === true;
        rtc.rtc.suspect(speaking);
        rtc.rtc.speech(speaking);
      }
      if (e.type === 'live.transcript') {
        const role = e.data['role'] as 'user' | 'assistant';
        const text = String(e.data['text']);
        provider.emit({
          type: 'transcript',
          providerGen: provider.state().providerGen,
          role,
          text,
        });
        expect(socket.controls().at(-1)).toMatchObject({ type: 'transcript', role, text });
        if (role === 'user' && text.trim()) {
          transcriptAt ??= e.at;
          rtc.rtc.confirmUser();
          expect(clears()).toHaveLength(1);
        }
      }
      if (transcriptAt === undefined) expect(clears()).toHaveLength(0);
    }
    const hasTranscript = transcriptAt !== undefined;
    expect(clears()).toHaveLength(hasTranscript ? 1 : 0);
    expect(rtc.rtc.position().playbackEpoch).toBe(hasTranscript ? 2 : 1);
    if (!hasTranscript) {
      expect(rtc.rtc.position().discarded).toBe(0);
      expect(rtc.controls.filter((c) => c.type === 'media_output').map((c) => c.playing)).toEqual([
        true,
      ]);
    }
    const events = r.events.map((e) =>
      parseEvent({
        schemaVersion: 1,
        seq: e.seq,
        time: new Date(Date.parse('2026-12-11T00:00:00Z') + e.at).toISOString(),
        type: e.type,
        sessionId: 'ses_00000000000000000000000000',
        clientGen: e.clientGen,
        providerGen: e.providerGen,
        source: 'replay',
        refs: [],
        data: e.data,
      }),
    );
    const findings = interruptionReport(events, 5).findings.map((e) => e.check);
    expect(findings.includes('stop_without_user_transcript')).toBe(!hasTranscript);
    if (hasTranscript) expect(findings).toContain('sustained_muted_output');
  } finally {
    rtc.rtc.closePeer();
    provider.done();
  }
  expect(rtc.time.pending).toBe(0);
}
function hosted(r: Replay) {
  const f = fixture(
    { idle: { policy: 'auto', standbyAfterSeconds: 1, closeAfterSeconds: 2 } },
    undefined,
    gptLiveCapabilities,
  );
  const responses = new Responses(
    'fixture',
    () => {},
    () => true,
  );
  Object.defineProperty(f.live, 'immediateWork', { get: () => responses.pending });
  let pauses = 0;
  Object.defineProperty(f.live, 'power', {
    value: () => {
      pauses++;
      return true;
    },
  });
  try {
    const c = f.client();
    f.hello(c);
    // Raw response lifecycle was not logged. Reconstruct an open response with hosted calls.
    responses.event({ type: 'response.created', response: { id: 'response' } }, 'delegation');
    let previous = 0,
      calls = 0;
    for (const e of r.events) {
      f.time.advance(e.at - previous);
      previous = e.at;
      if (e.type === 'live.hostedToolResult') {
        const item = { id: `search-${++calls}`, type: 'web_search_call' };
        responses.event(
          { type: 'response.output_item.added', response_id: 'response', item },
          'delegation',
        );
        responses.event(
          { type: 'response.output_item.done', response_id: 'response', item },
          'delegation',
        );
      }
      if (e.type === 'live.paused')
        f.emit({ type: 'paused', providerGen: 1, observation: 'observed' });
      expect(responses.pending).toBe(true);
      expect(pauses).toBe(0);
      expect(f.live.accepts(1)).toBe(true);
      expect(f.inputs).toHaveLength(1);
    }
    expect(calls).toBeGreaterThan(0);
    responses.event({ type: 'response.completed', response: { id: 'response' } }, 'delegation');
    f.time.advance(2250);
    expect(f.live.accepts(1)).toBe(false);
  } finally {
    responses.close();
    f.done();
  }
}
const drivers = {
  'start-quiet': startQuiet,
  restart,
  interruption,
  'hosted-search': hosted,
  'parrot-interruption': parrotInterruption,
  'repeated-result': repeatedResult,
};
for (const path of files) {
  const r = parseReplay(JSON.parse(readFileSync(path, 'utf8')));
  test(`owner replay ${path.split('/').at(-1)}`, () => drivers[r.scenario](r));
}

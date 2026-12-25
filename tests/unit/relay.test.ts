import { LiveConnectionRejected } from '@ovh/core/contracts';
import { voiceContext } from '../../packages/server/src/ingress/voice-context';
import { expect, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import { encodeAudio, decodeAudio, parseId } from '@ovh/core/contracts';
import type { AudioContext, AudioPacket, Call, PlaybackProgress, Task } from '@ovh/core/contracts';
import { RecoveryBuffer } from '../../packages/server/src/ingress/recovery-buffer';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { fixture } from './relay-fixture';
export { fixture, digest } from './relay-fixture';

const progress = (packet: AudioPacket): PlaybackProgress => ({
  clientGen: packet.header.clientGen,
  providerGen: packet.header.providerGen,
  playbackEpoch: packet.header.playbackEpoch,
  segment: 0,
  received: 5,
  rendered: 2,
  discarded: 3,
  missing: 0,
  concealed: 100,
  state: 'interrupted',
  status: 'interrupted',
});

test('a late detach cannot clear a replacement browser lease', () => {
  const lease = new LastClient();
  const previous = { send: () => true, close() {} };
  const current = { send: () => true, close() {} };
  lease.attach(previous);
  lease.attach(current);
  expect(lease.detach(previous)).toBe(false);
  expect(lease.current).toBe(current);
  expect(lease.detach(current)).toBe(true);
  expect(lease.current).toBeUndefined();
});

test('relay negotiates generations, transports PCM and logs metadata only', () => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  f.hello(c);
  expect(c.controls()).toMatchObject([{ type: 'welcome' }, { type: 'ready' }]);
  expect(f.state().providerGen).toBe(1);
  const packet = f.pcm();
  f.relay.receive(c.link, encodeAudio(packet));
  expect(f.live.audio).toEqual([packet]);
  const stale = f.pcm();
  stale.header.playbackEpoch--;
  f.relay.receive(c.link, encodeAudio(stale));
  expect(f.live.audio).toHaveLength(1);
  f.output();
  const output = decodeAudio(c.sent.at(-1) as Uint8Array);
  expect(output.samples).toEqual(packet.samples);
  expect(output.header.relayReceivedAtMs).toBe(Date.parse(f.time.clock.now()));
  f.emit({
    type: 'audio',
    providerGen: 0,
    segment: 0,
    position: 0,
    audio: 'AA==',
    attribution: 'unknown',
  });
  const events = JSON.stringify(f.store.events(0));
  expect(events).not.toContain('ZACc/w==');
  expect(events).not.toContain('resume-');
  expect(f.store.events(0).find((event) => event.type === 'playback.received')?.data).toEqual({
    segment: 0,
    position: 0,
    samples: 2,
    playbackEpoch: 1,
  });
  f.done();
});
test('clear accepts one epoch, rejects stale receipts and sends no cancel to provider', () => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  const clear = { type: 'clear', ...f.pcm().header, playbackEpoch: 2, rendered: 2, discarded: 3 };
  const control = {
    type: clear.type,
    clientGen: clear.clientGen,
    providerGen: clear.providerGen,
    playbackEpoch: clear.playbackEpoch,
    rendered: 2,
    discarded: 3,
    reason: 'manual',
  };
  f.relay.receive(c.link, JSON.stringify(control));
  f.relay.receive(c.link, JSON.stringify(control));
  const p = progress(f.pcm());
  f.relay.receive(c.link, JSON.stringify({ type: 'receipt', progress: p }));
  f.relay.receive(c.link, JSON.stringify({ type: 'receipt', progress: { ...p, providerGen: 0 } }));
  f.relay.receive(
    c.link,
    JSON.stringify({ type: 'receipt', progress: { ...p, playbackEpoch: 0 } }),
  );
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: p.clientGen,
      providerGen: p.providerGen,
      playbackEpoch: p.playbackEpoch,
      speaking: true,
      probability: 0.9,
      time: 100,
    }),
  );
  expect(f.live.progress).toEqual([p]);
  expect(f.live.received).toHaveLength(0);
  expect(f.store.events(0).some((event) => event.type === 'playback.activity')).toBe(true);
  f.done();
});
test('a late resume preserves the provider and replays only unplayed samples', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.output();
  const token = a.controls()[0]!.resumeToken;
  f.relay.detach(a.link);
  expect(f.store.snapshot(f.state().id).session.state).toBe('client_away');
  expect(f.live.accepts(1)).toBe(true);
  f.time.advance(125000);
  f.output(2);
  const b = f.client();
  f.hello(b, { resumeToken: token, lastPlayed: { segment: 0, samplePosition: 1 } });
  expect(f.state()).toMatchObject({ clientGen: 2, providerGen: 1, playbackEpoch: 1 });
  const replay = b.sent
    .filter((data): data is Uint8Array => typeof data !== 'string')
    .map(decodeAudio);
  expect(replay.map((packet) => [...packet.samples])).toEqual([[-100], [100, -100]]);
  expect(replay.every((packet) => packet.header.clientGen === 2)).toBe(true);
  expect(b.controls()[0]!.resumeToken).not.toBe(token);
  f.relay.receive(a.link, JSON.stringify({ type: 'receipt', progress: progress(f.pcm()) }));
  expect(f.live.progress).toHaveLength(0);
  f.done();
});
test('a resumed browser receives the latest context reading from the same provider session', () => {
  const f = fixture({
    prompt: 'Synthetic voice prompt.',
    live: { adapter: 'gemini-live', adapters: { 'gemini-live': { model: 'gemini-live-1' } } },
  });
  try {
    const first = f.client();
    f.hello(first);
    const token = first.controls()[0]!.resumeToken;
    const providerGen = f.state().providerGen;
    const contextReading = { source: 'prompt-estimate', ratio: 0.2, limit: 131072 } as const;
    f.relay.detach(first.link);
    f.emit({
      type: 'usage',
      providerGen,
      reporting: 'cumulative',
      estimate: false,
      contextReading,
    });
    const receivedAt = f.time.clock.now();
    f.time.advance(1000);
    const next = f.client();
    f.hello(next, { resumeToken: token });
    const expected: AudioContext = {
      type: 'context',
      providerGen,
      adapter: 'gemini-live',
      model: 'gemini-live-1',
      receivedAt,
      reading: contextReading,
    };
    expect(next.controls()).toContainEqual(expected);
    f.emit({ type: 'transcript', providerGen, role: 'user', text: 'Recent speech' });
    f.emit({ type: 'closed', providerGen, reason: 'transport_closed' });
    f.time.advance(3000);
    expect(f.state().providerGen).toBeGreaterThan(providerGen);
    const replacement = f.client();
    f.hello(replacement, { resumeToken: next.controls()[0]!.resumeToken });
    expect(replacement.controls().map(({ type }) => type)).not.toContain('context');
  } finally {
    f.done();
  }
});

test('replay reports evicted samples and plays the retained suffix independently of connection grace', () => {
  for (const gapMs of [5001, 70000]) {
    const f = fixture({ recovery: { bufferSeconds: 0.0001, graceSeconds: 0 } });
    const a = f.client();
    f.hello(a);
    f.output(0);
    f.relay.detach(a.link);
    f.time.advance(gapMs);
    f.output(2);
    const b = f.client();
    f.hello(b, { resumeToken: a.controls()[0]!.resumeToken });
    const replay = b.sent
      .filter((data): data is Uint8Array => typeof data !== 'string')
      .map(decodeAudio);
    expect(replay.map((packet) => packet.header.position)).toEqual([1, 2]);
    expect(replay.map((packet) => packet.samples.length)).toEqual([1, 2]);
    expect(b.controls().some((event) => event.reason === 'playback_replay_gap')).toBe(true);
    expect(
      f.injected.some(
        (item) =>
          item.mode === 'spoken' && String(item.text).includes(gapMs < 60000 ? 'Gap 5' : 'Back'),
      ),
    ).toBe(true);
    expect(f.state().providerGen).toBe(1);
    f.done();
  }
});
test('compare-and-set admits one hello, notifies displaced client and rejects stale links', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  const b = f.client();
  const c = f.client();
  f.hello(c);
  f.hello(b);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'taken_over' });
  expect(b.controls().at(-1)).toMatchObject({ reason: 'taken_over' });
  expect(a.closes).toBe(1);
  expect(b.closes).toBe(1);
  f.relay.detach(a.link);
  f.hello(a);
  expect(f.state().clientGen).toBe(2);
  expect(f.state().providerGen).toBe(1);
  f.relay.detach(c.link);
  f.time.advance(120001);
  expect(f.live.accepts(1)).toBe(true);
  f.done();
});
test('invalid resume is a new takeover without buffered audio', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.output();
  f.relay.detach(a.link);
  const b = f.client();
  f.hello(b, { resumeToken: 'invalid' });
  expect(b.sent.some((data) => typeof data !== 'string')).toBe(false);
  expect(f.state().playbackEpoch).toBe(2);
  f.done();
});
test('scheduled renewal restores roles and external state; a reported expiry ends the call', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Question' });
  f.emit({
    type: 'transcript',
    providerGen: 1,
    role: 'assistant',
    text: 'Unheard generated answer',
  });
  f.emit({
    type: 'ready',
    providerGen: 1,
    expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 2,
  });
  f.time.advance(5000);
  expect(f.inputs).toHaveLength(2);
  expect(f.inputs[1]!.history).toMatchObject([
    { role: 'user', text: 'Question' },
    { role: 'assistant' },
  ]);
  expect(f.inputs[1]!.history[1]!.text).toBe('Unheard generated answer');
  expect(f.inputs[1]!.historyBoundary).toBe(
    profileText(effectiveConfig([], false).values.profile.strings['history_boundary']!),
  );
  expect(f.inputs[1]!.stateBrief).toMatchObject({ source: 'runtime', kind: 'state' });
  f.emit({ type: 'closed', providerGen: 2, reason: 'expired' });
  f.time.advance(5000);
  expect(f.inputs).toHaveLength(2);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_expired' });
  f.time.advance(60000);
  expect(f.injected.some((item) => item.mode === 'silent')).toBe(false);
  f.done();
});
test('provider failures have bounded retries and cancel every timer', () => {
  const f = fixture();
  f.live.connect = () => {
    throw new LiveConnectionRejected('Credential unavailable');
  };
  const a = f.client();
  f.hello(a);
  f.time.advance(20000);
  expect(a.closes).toBe(1);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_unavailable' });
  expect(f.time.pending).toBe(0);
  f.done();
  const g = fixture();
  const b = g.client();
  g.hello(b);
  g.emit({ type: 'error', providerGen: 1, code: 'transport_error', message: 'transport_error' });
  g.relay.detach(b.link);
  g.time.advance(250); // a retry may keep the existing grace connection alive
  g.done();
});
test('ten renewals share one hard budget; explicit start can open again', () => {
  const f = fixture({ maxSessionSeconds: 15, idle: { reconnectActivitySeconds: 0 } });
  const a = f.client();
  f.hello(a);
  for (let i = 0; i < 10; i++) {
    f.emit({
      type: 'ready',
      providerGen: f.state().providerGen,
      expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 1,
    });
    f.time.advance(1000);
  }
  expect(f.inputs).toHaveLength(11);
  f.time.advance(5000);
  expect(a.closes).toBe(1);
  expect(f.live.accepts(f.state().providerGen)).toBe(false);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'limit' });
  const b = f.client();
  f.hello(b);
  expect(b.closes).toBe(1);
  const c = f.client();
  f.hello(c, { newStart: true });
  expect(f.live.accepts(f.state().providerGen)).toBe(true);
  f.done();
});
test('one malformed or invalid frame does not end an active call', () => {
  for (const bad of [
    '{',
    new Uint8Array(2),
    new Uint8Array([1, 0, 0, 0, 123]),
    JSON.stringify({ type: 'receipt', progress: { status: 'heard' } }),
    JSON.stringify({
      type: 'clear',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 500,
      rendered: 0,
      discarded: 0,
      reason: 'manual',
    }),
  ]) {
    const f = fixture();
    const a = f.client();
    f.hello(a);
    f.relay.receive(a.link, bad);
    expect(a.closes).toBe(0);
    expect(f.live.accepts(1)).toBe(true);
    const packet = f.pcm();
    f.relay.receive(a.link, encodeAudio(packet));
    expect(f.live.audio).toEqual([packet]);
    f.done();
  }
});

test('early frames are discarded and the same socket can still send hello', () => {
  const f = fixture();
  const a = f.client();
  f.relay.receive(a.link, new Uint8Array(2));
  expect(a.closes).toBe(0);
  f.hello(a);
  expect(f.live.accepts(1)).toBe(true);
  f.done();
});

test('repeated bad frames drop the socket and the browser can resume the same call', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  const resumeToken = a.controls()[0]!.resumeToken;
  for (let i = 0; i < 3; i++) f.relay.receive(a.link, '{"private frame":');
  expect(a.closes).toBe(1);
  expect(a.controls().some(({ reason }) => reason === 'invalid_audio_control')).toBe(false);
  expect(f.state().state).toBe('client_away');
  const b = f.client();
  f.hello(b, { resumeToken });
  expect(b.controls()[0]).toMatchObject({ type: 'welcome', resumed: true });
  expect(f.state()).toMatchObject({ clientGen: 2, providerGen: 1 });
  expect(f.inputs).toHaveLength(1);
  const discarded = f.store.events(0).filter((event) => event.type === 'audio.frame_discarded');
  expect(discarded.map((event) => event.data)).toMatchObject(
    [1, 2, 3].map((count) => ({
      path: 'receive.control',
      error: 'Malformed control JSON',
      state: 'attached',
      ready: true,
      count,
    })),
  );
  expect(JSON.stringify(discarded)).not.toContain('private frame');
  f.done();
});

test('a rejected control message is named by its kind, without its content', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.relay.receive(a.link, '{"type":"webrtc_stats","time":"private value"}');
  f.relay.receive(a.link, '{"type":"private words here"}');
  const discarded = f.store.events(0).filter((event) => event.type === 'audio.frame_discarded');
  expect(discarded.map((event) => event.data)).toMatchObject([
    { control: 'webrtc_stats', count: 1 },
    { control: 'unknown', count: 2 },
  ]);
  expect(JSON.stringify(discarded)).not.toContain('private');
  f.done();
});

test('a permanently broken browser stops after three reconnects even when a second tab starts', () => {
  const f = fixture();
  let client = f.client();
  f.hello(client, { newStart: true });
  let resumeToken = client.controls()[0]!.resumeToken;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) f.relay.receive(client.link, '{');
    expect(client.closes).toBe(1);
    client = f.client();
    f.hello(client, { resumeToken });
    expect(client.controls()[0]).toMatchObject({ resumed: true });
    resumeToken = client.controls()[0]!.resumeToken;
  }
  client = f.client();
  f.hello(client, { newStart: true });
  resumeToken = client.controls()[0]!.resumeToken;
  for (let j = 0; j < 3; j++) f.relay.receive(client.link, '{');
  expect(client.controls().at(-1)).toMatchObject({ reason: 'invalid_audio_control' });
  expect(client.closes).toBe(1);
  expect(f.relay.callActive).toBe(false);
  expect(f.store.events(0).find((event) => event.type === 'voice.finished')?.data).toMatchObject({
    path: 'recovery.limit',
    error: 'audio_reconnects_exhausted',
  });
  const stale = f.client();
  f.hello(stale, { resumeToken });
  expect(stale.controls().at(-1)).toMatchObject({ reason: 'invalid_audio_control' });
  expect(stale.closes).toBe(1);
  const fresh = f.client();
  f.hello(fresh, { newStart: true });
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  f.done();
});

test('sixty seconds without a bad frame restore the browser retry budget', () => {
  const f = fixture();
  let client = f.client();
  f.hello(client, { newStart: true });
  for (let i = 0; i < 3; i++) {
    const resumeToken = client.controls()[0]!.resumeToken;
    for (let j = 0; j < 3; j++) f.relay.receive(client.link, '{');
    expect(client.closes).toBe(1);
    client = f.client();
    f.hello(client, { resumeToken });
  }
  f.time.advance(60_000);
  const resumeToken = client.controls()[0]!.resumeToken;
  for (let j = 0; j < 3; j++) f.relay.receive(client.link, '{');
  expect(f.state().state).toBe('client_away');
  client = f.client();
  f.hello(client, { resumeToken });
  expect(client.controls()[0]).toMatchObject({ resumed: true });
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  f.done();
});

test('a provider send failure reconnects without finishing the call or losing its history', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  const id = f.state().id;
  const task: Task = {
    id: parseId('task', 'task_00000000000000000000000001'),
    sessionId: id,
    conversationId: f.state().conversationId,
    state: 'running',
    data: { agent: 'worker', title: 'Pending work' },
  };
  const unknownCall: Call = {
    id: parseId('call', 'call_00000000000000000000000002'),
    sessionId: id,
    state: 'unknown',
    data: { name: 'effect', scope: 'local', providerCallId: 'once', providerGen: 1, input: {} },
  };
  f.store.putRecord(task);
  f.store.putRecord(unknownCall);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Keep this conversation' });
  f.live.sendAudio = () => {
    throw new Error('Untrusted provider detail');
  };
  f.relay.receive(a.link, encodeAudio(f.pcm()));
  f.time.advance(5_000);
  expect(f.state().id).toBe(id);
  expect(f.inputs[1]?.history).toMatchObject([{ role: 'user', text: 'Keep this conversation' }]);
  const stateBrief = JSON.stringify(f.inputs[1]?.stateBrief);
  expect(stateBrief).toContain('Pending work');
  expect(stateBrief).toContain('unknown');
  expect(f.store.record(task.id)).toEqual(task);
  expect(f.store.record(unknownCall.id)).toEqual(unknownCall);
  expect(a.closes).toBe(0);
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  const retry = f.store.events(0).find((event) => event.type === 'provider.retry');
  expect(retry?.data).toMatchObject({
    path: 'receive.pcm.forward',
    error: 'Unexpected audio input handler failure',
    state: 'attached',
    ready: true,
  });
  expect(JSON.stringify(retry)).not.toContain('Untrusted provider detail');
  const providerRetries = f.store.events(0).filter((event) => event.type === 'provider.retry');
  f.relay.receive(a.link, JSON.stringify({ type: 'finish' }));
  f.time.advance(120_000);
  expect(f.inputs).toHaveLength(2);
  expect(f.store.events(0).filter((event) => event.type === 'provider.retry')).toEqual(
    providerRetries,
  );
  expect(f.store.events(0).find((event) => event.type === 'voice.finished')?.data).toMatchObject({
    path: 'receive.control.finish',
    error: 'user_ended',
    state: 'attached',
  });
  f.done();
});

test('a broken transport uses the configured grace; explicit finish closes immediately', () => {
  const f = fixture({ recovery: { graceSeconds: 120 } });
  const a = f.client();
  f.hello(a);
  a.blocked = true;
  f.emit({ type: 'transcript', providerGen: 1, role: 'assistant', text: 'test' });
  expect(a.closes).toBe(1);
  expect(f.live.accepts(1)).toBe(true);
  f.time.advance(120001);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
  const g = fixture();
  const b = g.client();
  b.blocked = true;
  g.hello(b);
  g.done();
  const h = fixture();
  const c = h.client();
  h.hello(c);
  h.relay.receive(c.link, JSON.stringify({ type: 'finish' }));
  expect(c.closes).toBe(1);
  h.done();
  const j = fixture();
  j.client();
  j.done();
});
test('recovery buffer bounds memory and cuts the cursor inside a segment', () => {
  const f = fixture();
  const buffer = new RecoveryBuffer(5);
  for (let i = 0; i < 7; i++) {
    const frame = f.pcm(i * 24000);
    frame.samples = new Int16Array(24000);
    frame.header.samples = 24000;
    buffer.append(frame);
  }
  expect(buffer.overflow).toBe(true);
  expect(buffer.covers()).toBe(false);
  expect(buffer.covers({ segment: 0, samplePosition: 1 })).toBe(false);
  expect(buffer.covers({ segment: 0, samplePosition: 60000 })).toBe(true);
  expect(buffer.replay().length).toBe(5);
  expect(buffer.replay({ segment: 0, samplePosition: 60000 })[0]!.samples.length).toBe(12000);
  expect(buffer.replay({ segment: 0, samplePosition: 200000 })).toEqual([]);
  buffer.acknowledge(72000);
  expect(buffer.replay()).toHaveLength(4);
  buffer.clear();
  expect(buffer.replay()).toEqual([]);
  f.done();
});

test('near-full context bridges compacted memory without provider replacement', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.store.conversation.save(f.state().id, 1, {
    conversation: 'Current discussion',
    important: 'Pending request',
  });
  f.emit({
    type: 'usage',
    providerGen: 1,
    seconds: 1,
    reporting: 'cumulative',
    estimate: false,
    contextUsageRatio: 0.95,
  });
  f.time.advance(500);
  expect(f.inputs).toHaveLength(1);
  expect(f.injected.length).toBeGreaterThan(0);
  for (const part of f.injected)
    expect(part).toMatchObject({
      mode: 'silent',
      text: { source: 'runtime', kind: 'internal' },
    });
  expect(f.store.events(0).some((event) => event.type === 'external.input')).toBe(true);
  f.done();
});

test('context pressure without compaction adds no invented memory, and final usage survives close', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  for (const ratio of [0.95, 0.96, 0.5, 0.95])
    f.emit({
      type: 'usage',
      providerGen: 1,
      seconds: 1,
      reporting: 'cumulative',
      estimate: false,
      contextUsageRatio: ratio,
    });
  f.emit({ type: 'usage', providerGen: 1, seconds: 2, reporting: 'cumulative', estimate: false });
  expect(f.injected.length).toBe(0);
  f.relay.receive(a.link, JSON.stringify({ type: 'finish' }));
  f.emit({ type: 'usage', providerGen: 1, seconds: 2, reporting: 'cumulative', estimate: false });
  f.emit({ type: 'closed', providerGen: 1, reason: 'close_requested' });
  expect(f.store.events(0).at(-1)?.type).toBe('live.closed');
  f.done();
});

test('provider renewal drops old-generation recovery PCM before the next resume', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Recent speech' });
  f.output(100);
  f.emit({
    type: 'ready',
    providerGen: 1,
    expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 1,
  });
  f.time.advance(5000);
  f.output();
  f.relay.detach(a.link);
  const b = f.client();
  f.hello(b, {
    resumeToken: a.controls()[0]!.resumeToken,
    lastPlayed: { segment: 0, samplePosition: 0 },
  });
  const replay = b.sent
    .filter((data): data is Uint8Array => typeof data !== 'string')
    .map(decodeAudio);
  expect(replay).toHaveLength(1);
  expect(replay[0]!.header).toMatchObject({ providerGen: 2, position: 0 });
  f.done();
});

test('a provider connection already past its expiry ends without retry', () => {
  const f = fixture();
  let connects = 0;
  f.live.connect = (input) => {
    connects++;
    f.emit({ type: 'ready', providerGen: input.providerGen, expiresAt: 1 });
  };
  const a = f.client();
  f.hello(a);
  f.time.advance(20000);
  expect(connects).toBe(1);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_expired' });
  expect(a.closes).toBe(1);
  f.done();
});

test('provider transport loss keeps retrying beyond ten attempts without a renewal ceiling', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 0 } });
  const connect = f.live.connect.bind(f.live);
  const opened: number[] = [];
  f.live.connect = (input) => {
    opened.push(Date.parse(f.time.clock.now()));
    if (input.providerGen >= 16) connect(input);
    else f.emit({ type: 'closed', providerGen: input.providerGen, reason: 'transport_closed' });
  };
  const a = f.client();
  f.hello(a, { newStart: true });
  f.time.advance(300_000);
  expect(f.state().providerGen).toBe(16);
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  expect(opened.slice(1).map((time, index) => time - opened[index]!)).toEqual([
    250,
    500,
    1000,
    2000,
    4000,
    8000,
    16000,
    ...Array<number>(8).fill(30000),
  ]);
  const tab = f.client();
  f.hello(tab, { newStart: true });
  f.emit({ type: 'closed', providerGen: 16, reason: 'transport_closed' });
  f.time.advance(30000);
  expect(f.state().providerGen).toBe(17);
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  expect(tab.closes).toBe(0);
  const events = f.store.events(0);
  expect(events.filter((event) => event.type === 'provider.retry')).toHaveLength(16);
  expect(events.some((event) => event.type === 'voice.finished')).toBe(false);
  f.emit({ type: 'closed', providerGen: 17, reason: 'transport_closed' });
  f.relay.receive(tab.link, JSON.stringify({ type: 'finish' }));
  f.time.advance(120000);
  expect(f.state().providerGen).toBe(17);
  expect(f.time.pending).toBe(0);
  f.done();
});

test('provider transport loss obeys only the configured renewal ceiling', () => {
  for (const maxRenewals of [0, 2, 12]) {
    const f = fixture({
      idle: { safetyCloseAfterSeconds: 0 },
      recovery: { maxRenewals },
    });
    let connects = 0;
    f.live.connect = (input) => {
      connects++;
      f.emit({ type: 'closed', providerGen: input.providerGen, reason: 'transport_closed' });
    };
    const a = f.client();
    f.hello(a);
    const resumeToken = a.controls()[0]!.resumeToken;
    f.time.advance(600_000);
    expect(connects).toBe(maxRenewals + 1);
    expect(f.state().providerGen).toBe(maxRenewals + 1);
    expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_limit' });
    expect(a.closes).toBe(1);
    expect(f.time.pending).toBe(0);
    const stale = f.client();
    f.hello(stale, { resumeToken });
    expect(stale.controls().at(-1)).toMatchObject({ reason: 'provider_limit' });
    expect(connects).toBe(maxRenewals + 1);
    f.done();
  }
});

test('near-future expiry has a minimum connection interval and a persistent renewal ceiling', () => {
  for (const expirySeconds of [1, 4]) {
    const f = fixture({
      idle: { reconnectActivitySeconds: 0 },
      recovery: { renewalMinSeconds: 5, maxRenewals: 2 },
    });
    const opened: number[] = [];
    f.live.connect = (input) => {
      opened.push(Date.parse(f.time.clock.now()));
      f.emit({
        type: 'ready',
        providerGen: input.providerGen,
        expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + expirySeconds,
      });
    };
    const a = f.client();
    f.hello(a);
    f.time.advance(30000);
    expect(opened).toHaveLength(3);
    expect(opened.slice(1).every((time, index) => time - opened[index]! >= 5000)).toBe(true);
    expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_limit' });
    expect(a.closes).toBe(1);
    f.done();
  }
});
test('periodic refresh skips unchanged state and audio-only events, but includes new records and unknown calls', () => {
  const f = fixture({ recovery: { refreshIntervalSeconds: 10, contextRenewalRatio: 0.8 } });
  const a = f.client();
  f.hello(a);
  f.time.advance(10000);
  expect(f.injected).toEqual([]);
  f.store.recordEvent(f.state().id, 'playback.diagnostic', {});
  f.time.advance(10000);
  expect(f.injected).toEqual([]);
  f.store.putRecord({
    id: parseId('task', 'task_00000000000000000000000001'),
    sessionId: f.state().id,
    conversationId: f.state().conversationId,
    state: 'running',
    data: { agent: 'worker', title: 'Pending work', text: 'Pending work' },
  });
  f.store.putRecord({
    id: parseId('call', 'call_00000000000000000000000002'),
    sessionId: f.state().id,
    state: 'unknown',
    data: { name: 'effect', scope: 'local', providerCallId: 'once', providerGen: 1, input: {} },
  });
  f.store.putRecord({
    id: parseId('call', 'call_00000000000000000000000003'),
    sessionId: f.state().id,
    state: 'succeeded',
    data: {},
  });
  f.time.advance(10000);
  const count = f.injected.length;
  expect(count).toBeGreaterThan(0);
  expect(JSON.stringify(f.injected)).toContain('unknown');
  f.time.advance(10000);
  expect(f.injected.length).toBe(count);
  f.emit({
    type: 'usage',
    providerGen: 1,
    seconds: 1,
    reporting: 'cumulative',
    estimate: false,
    contextUsageRatio: 0.85,
  });
  expect(f.injected.length).toBe(count);
  f.done();
});

test('large runtime state preserves every record and full Unicode fields', () => {
  const f = fixture();
  const id = f.state().id;
  for (let i = 0; i < 100; i++)
    f.store.putRecord({
      id: parseId('task', `task_${String(i).padStart(26, '0')}`),
      sessionId: id,
      conversationId: f.state().conversationId,
      state: 'running',
      data: { agent: 'worker', title: 'Pending work', output: 'ä\\"😀'.repeat(1000), index: i },
    });
  const context = voiceContext(f.store, id);
  const decoded = JSON.parse(context.text) as {
    tasks: { data: { index: number; output: string } }[];
  };
  expect(decoded.tasks).toHaveLength(100);
  expect(decoded.tasks[0]!.data.index).toBe(0);
  expect(decoded.tasks.at(-1)!.data.index).toBe(99);
  expect(decoded.tasks[0]!.data.output).toBe(f.store.snapshot(id).tasks[0]!.data.output as string);
  expect(f.store.snapshot(id).tasks).toHaveLength(100);
  f.done();
});

test('typed call readiness survives slow startup and rejects only on cancellation or call end', async () => {
  const f = fixture();
  f.live.connect = () => {};
  const a = f.client();
  f.hello(a);
  const abort = new AbortController();
  const ready = f.relay.waitForReady(new AbortController().signal);
  const canceled = f.relay.waitForReady(abort.signal);
  f.time.advance(15000);
  abort.abort();
  expect(await canceled).toBe(false);
  f.emit({ type: 'ready', providerGen: 1 });
  expect(await ready).toBe(true);
  f.emit({ type: 'error', providerGen: 1, code: 'transport_error', message: 'Disconnected' });
  const ended = f.relay.waitForReady(new AbortController().signal);
  f.relay.receive(a.link, JSON.stringify({ type: 'finish' }));
  expect(await ended).toBe(false);
  f.done();
});

test('a synchronous transport failure retries startup and a handshake rejection ends it', () => {
  const f = fixture();
  let attempts = 0;
  f.live.connect = () => {
    attempts++;
    if (attempts <= 5) throw new Error('Provider transport temporarily unavailable');
  };
  const a = f.client();
  f.hello(a);
  f.time.advance(10000);
  expect(attempts).toBe(6);
  expect(a.closes).toBe(0);
  f.emit({
    type: 'error',
    providerGen: f.state().providerGen,
    code: 'provider_rejected',
    message: 'Rejected',
  });
  expect(a.closes).toBe(1);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_unavailable' });
  f.time.advance(60000);
  expect(attempts).toBe(6);
  f.done();
});

test('the replay safety cap retains the last packets and marks earlier unplayed audio unavailable', () => {
  const f = fixture();
  const buffer = new RecoveryBuffer();
  const samples = new Int16Array(24000);
  const frames = 800;
  for (let i = 0; i < frames; i++) {
    const { header } = f.pcm(i * samples.length);
    buffer.append({ header: { ...header, samples: samples.length }, samples });
  }
  expect(buffer.overflow).toBe(true);
  expect(buffer.covers({ segment: 0, samplePosition: 0 })).toBe(false);
  const replay = buffer.replay();
  expect(replay.reduce((total, frame) => total + frame.samples.length, 0)).toBe(16 * 1024 * 1024);
  expect(replay[0]?.header.position).toBe(frames * samples.length - 16 * 1024 * 1024);
  f.done();
});

test.each([false, true])(
  'reload keeps its original deadline even after provider hangup: %s',
  (hangup) => {
    const f = fixture({ recovery: { leaveSeconds: 20 } });
    const a = f.client('operator');
    f.hello(a);
    const callId = f.relay.callId();
    f.relay.receive(a.link, JSON.stringify({ type: 'leaving' }));
    expect(f.live.accepts(1)).toBe(true);
    f.relay.detach(a.link);
    expect(f.relay.describeCall('operator')?.reloadRemainingMs).toBe(20000);
    f.time.advance(19000);
    if (hangup)
      f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'remote_hangup' });
    expect(f.relay.describeCall('operator')?.reloadRemainingMs).toBe(1000);
    expect(f.relay.describeCall('another-operator')).toBeUndefined();
    expect(f.live.accepts(1)).toBe(!hangup);
    const b = f.client('operator');
    f.hello(b, { resumeToken: a.controls()[0]!.resumeToken });
    expect(f.relay.describeCall('operator')?.reloadRemainingMs).toBeUndefined();
    expect(f.state().providerGen).toBe(hangup ? 2 : 1);
    expect(f.relay.callId()).toBe(callId);
    f.time.advance(60000);
    expect(f.live.accepts(f.state().providerGen)).toBe(true);
    f.done();
    const g = fixture({ recovery: { leaveSeconds: 20 } });
    const c = g.client();
    g.hello(c);
    g.relay.receive(c.link, JSON.stringify({ type: 'leaving' }));
    g.relay.detach(c.link);
    g.time.advance(19000);
    if (hangup)
      g.emit({ type: 'closed', providerGen: g.state().providerGen, reason: 'remote_hangup' });
    g.time.advance(1001);
    expect(g.live.accepts(1)).toBe(false);
    expect(g.relay.callActive).toBe(false);
    g.done();
  },
);

test('a provider hangup without an away timer ends the call instead of retaining an unbounded resume', () => {
  const f = fixture({ recovery: { graceSeconds: 0 } });
  const a = f.client('operator');
  f.hello(a);
  const token = a.controls()[0]!.resumeToken;
  f.relay.detach(a.link);
  f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'remote_hangup' });
  expect(f.relay.callActive).toBe(false);
  expect(f.relay.describeCall('operator')).toBeUndefined();
  const b = f.client('operator');
  f.hello(b, { resumeToken: token, capabilities: ['resume-only'] });
  expect(b.controls().some(({ reason }) => reason === 'resume_unavailable')).toBe(true);
  expect(f.inputs).toHaveLength(1);
  f.done();
});
test('leaving with the window off ends the call at once, like finish; a lost link without it keeps the grace rules', () => {
  const f = fixture({ recovery: { leaveSeconds: 0 } });
  const a = f.client();
  f.hello(a);
  f.relay.receive(a.link, JSON.stringify({ type: 'leaving' }));
  expect(a.closes).toBe(1);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
  const g = fixture({ recovery: { leaveSeconds: 20 } });
  const b = g.client('operator');
  g.hello(b);
  g.relay.detach(b.link);
  expect(g.relay.describeCall('operator')?.reloadRemainingMs).toBeUndefined();
  g.time.advance(60000);
  expect(g.live.accepts(1)).toBe(true);
  g.done();
});

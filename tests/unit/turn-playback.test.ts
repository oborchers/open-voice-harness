import { test, expect } from 'bun:test';
import type { LiveEvent, PlaybackProgress } from '@ovh/core/contracts';
import { TurnPlayback } from '../../packages/server/src/ingress/turn-playback';
import { harness } from './helpers';

function fixture() {
  const h = harness();
  const id = h.store.create('/test').id;
  const session = h.store.snapshot(id).session;
  const playback = new TurnPlayback(h.store, id);
  const turn: Extract<LiveEvent, { type: 'outputTurn' }> = {
    type: 'outputTurn',
    providerGen: session.providerGen,
    responseId: 'turn-a',
    startPosition: 0,
    endPosition: 480,
    interrupted: false,
  };
  const receipt: PlaybackProgress = {
    clientGen: session.clientGen,
    providerGen: session.providerGen,
    playbackEpoch: session.playbackEpoch,
    segment: 0,
    received: 480,
    rendered: 480,
    discarded: 0,
    missing: 0,
    concealed: 0,
    samplePosition: 480,
    positionConfidence: 'estimated',
    state: 'running',
    status: 'uncertain',
    evidence: {
      attribution: 'unknown',
      endConfirmed: false,
      deviceKnown: true,
      uninterrupted: true,
    },
  };
  const append = (responseId = 'turn-a', providerGen = session.providerGen) =>
    h.store.transcript(id, {
      role: 'assistant',
      text: 'Erklärung.',
      origin: 'voice',
      hearing: 'uncertain',
      responseId,
      providerGen,
    });
  const hearing = () => h.store.conversations.history(id).map((entry) => entry.hearing);
  return { ...h, id, session, playback, turn, receipt, append, hearing };
}
test('complete turn rendering updates every correlated fragment durably without duplicating text or history', () => {
  const f = fixture();
  f.append();
  f.append();
  f.append('other');
  f.append('turn-a', 99);
  f.playback.audio(f.session);
  f.playback.turn(f.turn);
  f.playback.receipt({ ...f.receipt, samplePosition: 479 });
  expect(f.hearing()).toEqual(['uncertain', 'uncertain', 'uncertain', 'uncertain']);
  f.playback.receipt(f.receipt);
  expect(f.hearing()).toEqual(['heard', 'heard', 'uncertain', 'uncertain']);
  const events = f.store.events(0).filter((e) => e.type === 'conversation.transcript');
  expect(events).toHaveLength(6);
  expect(f.store.conversations.history(f.id)).toHaveLength(4);
  f.playback.receipt(f.receipt);
  f.store.confirmTranscriptPlayback(f.id, f.turn.providerGen, f.turn.responseId);
  expect(f.store.events(0).filter((e) => e.type === 'conversation.transcript')).toHaveLength(6);
  f.db.close();
});
test('receipt before turn end works, but interrupted, missing, discarded, wrong-generation and suspended playback stay uncertain', () => {
  const bad: Partial<PlaybackProgress>[] = [
    { clientGen: 99 },
    { providerGen: 99 },
    { playbackEpoch: 99 },
    { state: 'suspended' },
    { status: 'interrupted' },
    { discarded: 1 },
    { missing: 1 },
    {
      evidence: {
        attribution: 'unknown',
        endConfirmed: false,
        deviceKnown: false,
        uninterrupted: true,
      },
    },
  ];
  for (const patch of bad) {
    const f = fixture();
    f.append();
    f.playback.audio(f.session);
    f.playback.turn(f.turn);
    f.playback.receipt({ ...f.receipt, ...patch });
    expect(f.hearing()).toEqual(['uncertain']);
    f.db.close();
  }
  for (const key of ['samplePosition', 'evidence'] as const) {
    const f = fixture();
    f.append();
    f.playback.audio(f.session);
    f.playback.event(f.turn);
    const missing = { ...f.receipt };
    delete missing[key];
    f.playback.receipt(missing);
    expect(f.hearing()).toEqual(['uncertain']);
    f.db.close();
  }
  for (const interrupt of ['provider', 'local', 'reset', 'empty', 'no-audio'] as const) {
    const f = fixture();
    f.append();
    if (interrupt !== 'no-audio') f.playback.audio(f.session);
    if (interrupt === 'local') f.playback.interrupt();
    if (interrupt === 'reset') f.playback.reset();
    f.playback.turn({
      ...f.turn,
      interrupted: interrupt === 'provider',
      endPosition: interrupt === 'empty' ? 0 : 480,
    });
    f.playback.receipt(f.receipt);
    expect(f.hearing()).toEqual(['uncertain']);
    f.db.close();
  }
  const f = fixture();
  f.append();
  f.playback.audio(f.session);
  f.playback.event({ type: 'ready', providerGen: f.turn.providerGen });
  f.playback.receipt(f.receipt);
  f.playback.turn(f.turn);
  expect(f.hearing()).toEqual(['heard']);
  f.db.close();
});

test('interrupting queued audio after turnComplete does not taint the next turn or carry old epoch counters', () => {
  const f = fixture();
  f.append();
  f.playback.audio(f.session);
  f.playback.turn(f.turn);
  f.playback.interrupt();
  f.playback.receipt({ ...f.receipt, state: 'interrupted', discarded: 480, missing: 20 });
  const next = { ...f.session, playbackEpoch: f.session.playbackEpoch + 1 };
  f.append('turn-b');
  f.playback.audio(next);
  f.playback.turn({ ...f.turn, responseId: 'turn-b', startPosition: 480, endPosition: 960 });
  f.playback.receipt({ ...f.receipt, playbackEpoch: next.playbackEpoch, samplePosition: 960 });
  expect(f.hearing()).toEqual(['uncertain', 'heard']);
  f.db.close();
});
test('audio baselines ignore receipts from different client or provider generations', () => {
  for (const patch of [{ clientGen: 99 }, { providerGen: 99 }]) {
    const f = fixture();
    f.append();
    f.playback.receipt({ ...f.receipt, ...patch, discarded: 30, missing: 20 });
    f.playback.audio(f.session);
    f.playback.turn(f.turn);
    f.playback.receipt(f.receipt);
    expect(f.hearing()).toEqual(['heard']);
    f.db.close();
  }
});

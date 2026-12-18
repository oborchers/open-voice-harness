import { test, expect } from 'bun:test';
import type { LiveEvent, PlaybackProgress } from '@ovh/core/contracts';
import { TurnPlayback } from '../../packages/server/src/ingress/turn-playback';
import { harness } from './helpers';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const h = harness(undefined, time.clock);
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
  return { ...h, time, id, session, playback, turn, receipt, append, hearing };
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
  expect(f.hearing()).toEqual(['played', 'played', 'uncertain', 'uncertain']);
  const events = f.store.events(0).filter((e) => e.type === 'conversation.transcript');
  expect(events).toHaveLength(6);
  expect(f.store.conversations.history(f.id)).toHaveLength(4);
  f.playback.receipt(f.receipt);
  f.store.markTranscript(f.id, f.turn.providerGen, f.turn.responseId, 'played');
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
    const cut = interrupt === 'provider' || interrupt === 'local';
    expect(f.hearing()).toEqual([cut ? 'interrupted' : 'uncertain']);
    f.db.close();
  }
  const f = fixture();
  f.append();
  f.playback.audio(f.session);
  f.playback.event({ type: 'ready', providerGen: f.turn.providerGen });
  f.playback.receipt(f.receipt);
  f.playback.turn(f.turn);
  expect(f.hearing()).toEqual(['played']);
  f.db.close();
});

test('interrupting queued audio after turnComplete does not taint the next turn or carry old epoch counters', () => {
  const f = fixture();
  f.append();
  f.playback.audio(f.session);
  f.playback.turn(f.turn);
  f.playback.interrupt();
  const stop = { samplePosition: 0, discarded: 480, missing: 20 };
  f.playback.receipt({ ...f.receipt, state: 'interrupted', ...stop });
  const next = { ...f.session, playbackEpoch: f.session.playbackEpoch + 1 };
  f.append('turn-b');
  f.playback.audio(next);
  f.playback.turn({ ...f.turn, responseId: 'turn-b', startPosition: 480, endPosition: 960 });
  f.playback.receipt({ ...f.receipt, playbackEpoch: next.playbackEpoch, samplePosition: 960 });
  expect(f.hearing()).toEqual(['interrupted', 'played']);
  f.db.close();
});
test('a stop settles ended turns by the position reported with it', () => {
  for (const [samplePosition, hearing] of [
    [480, 'uncertain'],
    [479, 'interrupted'],
  ] as const) {
    const f = fixture();
    f.append();
    f.playback.audio(f.session);
    f.playback.turn(f.turn);
    // The last periodic receipt predates the end of the answer.
    f.playback.receipt({ ...f.receipt, samplePosition: 100 });
    f.playback.interrupt();
    expect(f.hearing()).toEqual(['uncertain']);
    f.playback.receipt({ ...f.receipt, samplePosition, status: 'interrupted' });
    expect(f.hearing()).toEqual([hearing]);
    f.db.close();
  }
});
test('a receipt without a position leaves a stopped answer unconfirmed', () => {
  const f = fixture();
  f.append();
  f.playback.audio(f.session);
  f.playback.turn(f.turn);
  f.playback.interrupt();
  const reset = { ...f.receipt };
  delete reset.samplePosition;
  f.playback.receipt(reset);
  expect(f.hearing()).toEqual(['uncertain']);
  f.db.close();
});
test('a stop during a turn cuts it when the turn ends, with text arriving either side', () => {
  const f = fixture();
  f.playback.audio(f.session);
  f.playback.interrupt();
  f.append();
  f.playback.turn(f.turn);
  expect(f.hearing()).toEqual(['interrupted']);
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
    expect(f.hearing()).toEqual(['played']);
    f.db.close();
  }
});

test('six Gemini hearing-test ranges can finish with quiet trimming and no lost speech', () => {
  // Source ranges and discard totals from the second hearing test. Model the
  // discard delta as quiet trimming; the old receipts did not distinguish it.
  const turns = [
    { start: 0, end: 88081, prior: 0, discarded: 15360, rendered: 72721 },
    { start: 88081, end: 350162, prior: 15360, discarded: 37440, rendered: 312722 },
    { start: 350162, end: 552483, prior: 37440, discarded: 52560, rendered: 499923 },
    { start: 648483, end: 802564, prior: 0, discarded: 8160, rendered: 145921 },
    { start: 1450565, end: 1637286, prior: 0, discarded: 8400, rendered: 178321 },
    { start: 1637286, end: 1849446, prior: 8400, discarded: 21360, rendered: 377521 },
  ];
  for (const { start, end, prior, discarded, rendered } of turns) {
    const f = fixture();
    f.append();
    f.playback.receipt({
      ...f.receipt,
      samplePosition: start,
      discarded: prior,
      quietTrimmed: prior,
    });
    f.playback.audio(f.session);
    f.playback.turn({ ...f.turn, startPosition: start, endPosition: end });
    const progress = { ...f.receipt, samplePosition: end, discarded, rendered };
    f.playback.receipt({ ...progress, quietTrimmed: discarded - 240 });
    expect(f.hearing()).toEqual(['uncertain']);
    f.playback.receipt({ ...progress, quietTrimmed: discarded });
    expect(f.hearing()).toEqual(['played']);
    f.db.close();
  }
});

test('a turn that played with the sound off, now or at any time, is never confirmed as played', () => {
  for (const when of ['before', 'during', 'pending'] as const) {
    const f = fixture();
    const sound = (off: boolean) => {
      f.time.advance(1);
      f.store.resultReading.setSound(f.id, off);
      f.time.advance(1);
    };
    f.append();
    if (when === 'before') sound(true);
    f.playback.audio(f.session);
    if (when === 'during') {
      sound(true);
      sound(false);
    }
    f.playback.turn(f.turn);
    if (when === 'pending') sound(true);
    f.playback.receipt(f.receipt);
    expect(f.hearing()).toEqual(['uncertain']);
    f.db.close();
  }
});

test('a turn after the sound is on again is confirmed as played', () => {
  const f = fixture();
  f.append();
  f.store.resultReading.setSound(f.id, true);
  f.time.advance(1);
  f.store.resultReading.setSound(f.id, false);
  f.time.advance(1);
  f.playback.audio(f.session);
  f.playback.turn(f.turn);
  f.playback.receipt(f.receipt);
  expect(f.hearing()).toEqual(['played']);
  f.db.close();
});

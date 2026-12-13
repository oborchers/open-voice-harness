import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import type { ProfileText } from '@ovh/core/contracts';
import { fixture } from './relay-fixture';

function setup() {
  const f = fixture({
    strings: { interruption_instructions: 'Stop and listen to the new request.' },
  });
  const steering: ProfileText[] = [];
  Object.defineProperty(f.live, 'steer', {
    value: (text: ProfileText) => {
      steering.push(text);
      return true;
    },
  });
  const c = f.client();
  f.hello(c);
  function clear(reason: 'speech' | 'manual' | 'device', confirmedSpeech?: true) {
    const s = f.state();
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'clear',
        clientGen: s.clientGen,
        providerGen: s.providerGen,
        playbackEpoch: s.playbackEpoch + 1,
        rendered: 0,
        discarded: 0,
        reason,
        ...(confirmedSpeech ? { speechEvidence: 'transcript' } : {}),
      }),
    );
  }
  function transcript(
    role: 'user' | 'assistant',
    text = 'new request',
    providerGen = f.state().providerGen,
  ) {
    f.emit({ type: 'transcript', providerGen, role, text });
  }
  function control(extra: { type: string; [key: string]: unknown }) {
    const s = f.state();
    f.relay.receive(
      c.link,
      JSON.stringify({
        clientGen: s.clientGen,
        providerGen: s.providerGen,
        playbackEpoch: s.playbackEpoch,
        ...(extra.type === 'activity' ? { probability: 1 } : {}),
        ...extra,
      }),
    );
    expect(c.closes).toBe(0);
  }
  return { ...f, c, clear, transcript, steering, control };
}
test('provider user transcript before the browser clear confirms the stop once', () => {
  const f = setup();
  try {
    f.output();
    f.control({ type: 'activity', speaking: true, time: 0 });
    expect(f.steering).toEqual([]);
    f.transcript('user');
    expect(f.steering).toEqual([]);
    f.clear('speech', true);
    expect(f.steering).toHaveLength(1);
    f.clear('speech', true);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});
test('speech clear waits for nonempty provider user evidence, never ducking or assistant output', () => {
  const f = setup();
  try {
    const s = f.state();
    f.relay.receive(
      f.c.link,
      JSON.stringify({
        type: 'diagnostic',
        clientGen: s.clientGen,
        providerGen: s.providerGen,
        playbackEpoch: s.playbackEpoch,
        time: 0,
        ducking: true,
      }),
    );
    f.transcript('user');
    expect(f.steering).toEqual([]);
    f.output();
    f.clear('speech');
    f.transcript('assistant');
    f.transcript('user', ' ');
    f.transcript('user', 'stale', s.providerGen - 1);
    expect(f.steering).toEqual([]);
    f.transcript('user');
    f.transcript('user');
    expect(f.steering).toEqual([profileText('Stop and listen to the new request.')]);
    expect(f.store.events(0).filter((e) => e.type === 'live.interruption_requested')).toHaveLength(
      1,
    );
  } finally {
    f.done();
  }
});
test('manual stop steers immediately, device clearing never steers', () => {
  const f = setup();
  try {
    f.clear('device');
    f.transcript('user');
    expect(f.steering).toEqual([]);
    f.output();
    f.clear('manual');
    f.transcript('user');
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});
test('unconfirmed speech stop cannot redirect a replacement provider', () => {
  const f = setup();
  try {
    f.output();
    f.clear('speech');
    f.relay.receive(f.c.link, JSON.stringify({ type: 'finish' }));
    const c = f.client();
    f.hello(c, { newStart: true });
    f.transcript('user');
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});
test('a late ordinary user turn cannot confirm an expired false stop', () => {
  const f = setup();
  try {
    f.output();
    f.clear('speech');
    f.time.advance(8000);
    f.transcript('user');
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});
test('residual audio preserves a long interruption and idle manual clears send nothing', () => {
  const f = setup();
  try {
    f.clear('manual');
    expect(f.steering).toEqual([]);
    f.control({ type: 'activity', speaking: true, time: 0 });
    f.output();
    f.clear('speech');
    f.output();
    f.time.advance(3000);
    f.control({ type: 'activity', speaking: false, time: 3000 });
    f.time.advance(500);
    f.transcript('user');
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});
test('explicit client false-stop release clears confirmation and rejects stale epochs', () => {
  const f = setup();
  try {
    f.output();
    f.clear('speech');
    f.control({ type: 'interruption_released', playbackEpoch: f.state().playbackEpoch - 1 });
    f.transcript('user');
    expect(f.steering).toHaveLength(1);
    f.output();
    f.clear('speech');
    f.control({ type: 'interruption_released' });
    f.transcript('user');
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});
test('a missing speech-end event cannot leave confirmation pending beyond fifteen seconds', () => {
  const f = setup();
  try {
    f.control({ type: 'activity', speaking: true, time: 0 });
    f.output();
    f.clear('speech');
    f.time.advance(15000);
    f.transcript('user');
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});

test('confirmed, released and expired stops retain their IDs and generation evidence', () => {
  const f = setup();
  try {
    f.output();
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'assistant',
      text: 'answer',
      responseId: 'original-answer',
    });
    f.clear('speech');
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'assistant',
      text: 'tail',
      responseId: 'later-answer',
    });
    f.transcript('user');
    const requested = f.store
      .events(0)
      .find((event) => event.type === 'live.interruption_requested')!;
    const data = requested.data as { interruptionId: string; responseId: string };
    expect(data.responseId).toBe('original-answer');
    expect(data.interruptionId).toBe(
      `stop_${requested.clientGen}_${requested.providerGen}_${f.state().playbackEpoch}`,
    );
    expect(
      f.store
        .events(0)
        .filter(
          (event) =>
            event.type === 'live.interruption' &&
            (event.data as { interruptionId: string }).interruptionId === data.interruptionId,
        )
        .map((event) => (event.data as { phase: string }).phase),
    ).toEqual(['stopped', 'confirmed', 'completed']);
    f.output();
    f.clear('speech');
    f.control({ type: 'interruption_released' });
    f.output();
    f.clear('speech');
    f.time.advance(8000);
    const phases = f.store
      .events(0)
      .filter((event) => event.type === 'live.interruption')
      .map((event) => (event.data as { phase: string }).phase);
    expect(phases).toContain('released');
    expect(phases).toContain('confirmation_timeout');
  } finally {
    f.done();
  }
});

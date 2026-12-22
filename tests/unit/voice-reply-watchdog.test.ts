import { expect, test } from 'bun:test';
import type { ProfileText } from '@ovh/core/contracts';
import { fixture } from './relay-fixture';

function setup(strings: Record<string, string> = {}, accepted = true) {
  const f = fixture({ strings });
  const steering: ProfileText[] = [];
  Object.defineProperty(f.live, 'steer', {
    value: (instruction: ProfileText) => {
      steering.push(instruction);
      return accepted;
    },
  });
  const client = f.client();
  f.hello(client);
  const control = (extra: { type: string; [key: string]: unknown }) =>
    f.relay.receive(
      client.link,
      JSON.stringify({
        clientGen: f.state().clientGen,
        providerGen: f.state().providerGen,
        playbackEpoch: f.state().playbackEpoch,
        ...(extra.type === 'clear' ? {} : { time: 0 }),
        ...(extra.type === 'activity' ? { probability: 1 } : {}),
        ...extra,
      }),
    );
  const transcript = (role: 'user' | 'assistant' = 'user', text = 'A request') =>
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role,
      text,
    });
  const activity = (speaking: boolean) => control({ type: 'activity', speaking });
  const recoveries = () => f.store.events(0).filter((e) => e.type === 'live.reply_recovery');
  return { ...f, newClient: f.client, steering, client, control, activity, transcript, recoveries };
}

test('silent Live input receives one recovery after eight seconds, even with a silent injection', () => {
  const f = setup();
  try {
    f.activity(true);
    f.transcript();
    f.time.advance(20000);
    expect(f.steering).toEqual([]);
    f.activity(false);
    f.time.advance(7999);
    f.emit({ type: 'injectAck', providerGen: f.state().providerGen, id: 'state', mode: 'silent' });
    expect(f.steering).toEqual([]);
    f.time.advance(1);
    expect(f.steering).toHaveLength(1);
    expect(f.recoveries()).toHaveLength(1);
    expect(f.recoveries()[0]?.data).toMatchObject({
      accepted: true,
      latencyMs: 8000,
      reason: 'client_activity',
    });
    f.time.advance(60000);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test.each(['audio', 'caption', 'media'] as const)('a normal %s reply cancels recovery', (kind) => {
  const f = setup();
  try {
    f.transcript();
    f.time.advance(1000);
    if (kind === 'audio') f.output();
    if (kind === 'caption') f.transcript('assistant');
    if (kind === 'media') f.control({ type: 'media_output', playing: true });
    f.time.advance(10000);
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});

test('transcript quiet is an estimated fallback and new speech postpones recovery', () => {
  const f = setup();
  try {
    f.transcript('user', ' ');
    f.activity(true);
    f.activity(false);
    f.time.advance(9000);
    expect(f.steering).toEqual([]);
    f.transcript();
    f.time.advance(7000);
    f.activity(true);
    f.time.advance(12000);
    expect(f.steering).toEqual([]);
    f.transcript();
    f.activity(false);
    f.time.advance(8000);
    expect(f.steering).toHaveLength(1);
    f.activity(true);
    f.activity(false);
    f.transcript();
    f.time.advance(8000);
    expect(f.recoveries().at(-1)?.data).toMatchObject({ reason: 'transcript_quiet' });
  } finally {
    f.done();
  }
});

test.each(['hangup', 'away', 'manual', 'disabled', 'provider'] as const)(
  'recovery stops on %s',
  (kind) => {
    const f = setup(kind === 'disabled' ? { reply_recovery: '' } : {});
    try {
      f.transcript();
      if (kind === 'hangup') f.relay.receive(f.client.link, JSON.stringify({ type: 'finish' }));
      if (kind === 'away') f.relay.detach(f.client.link);
      if (kind === 'manual')
        f.control({
          type: 'clear',
          playbackEpoch: f.state().playbackEpoch + 1,
          rendered: 0,
          discarded: 0,
          reason: 'manual',
        });
      if (kind === 'provider')
        f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'remote_hangup' });
      f.time.advance(10000);
      expect(f.steering).toEqual([]);
    } finally {
      f.done();
    }
  },
);

test('recovery records a rejected steering command once', () => {
  const f = setup({}, false);
  try {
    f.transcript();
    f.time.advance(8000);
    expect(f.recoveries()[0]?.data).toMatchObject({
      accepted: false,
      pendingWork: false,
      providerAcceptance: 'unknown',
    });
    f.time.advance(20000);
    expect(f.steering).toHaveLength(1);
    f.activity(true);
    f.transcript();
    f.activity(false);
    f.time.advance(8000);
    expect(f.steering).toHaveLength(2);
    expect(f.recoveries().at(-1)?.data).toMatchObject({ accepted: false });
  } finally {
    f.done();
  }
});

test.each([
  { ready: false, active: true, away: false },
  { ready: true, active: false, away: false },
  { ready: true, active: true, away: true },
])('an expired wait cannot steer an unavailable call: %j', async (state) => {
  const { VoiceReplyWatchdog } =
    await import('../../packages/server/src/ingress/voice-reply-watchdog');
  const f = setup();
  const watchdog = new VoiceReplyWatchdog({
    store: f.store,
    id: f.state().id,
    live: f.live,
    scheduler: f.time.scheduler,
    instruction: 'Answer the latest spoken request.',
    state: () => state,
  });
  try {
    watchdog.event({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'user',
      text: 'Question',
    });
    f.time.advance(8000);
    expect(f.steering).toEqual([]);
    expect(f.recoveries()).toEqual([]);
  } finally {
    watchdog.reset();
    f.done();
  }
});

function working(f: ReturnType<typeof setup>) {
  const state = { work: true };
  Object.defineProperty(f.live, 'immediateWork', { get: () => state.work });
  return state;
}

const oldCall = (f: ReturnType<typeof setup>, callId: string) =>
  f.emit({
    type: 'toolRequested',
    providerGen: f.state().providerGen,
    callId,
    callScope: 'fixture',
    responseId: 'response',
    name: 'read',
    arguments: '{}',
  });

test('a new request during running work gets one reminder, despite further old calls', () => {
  const f = setup();
  try {
    working(f);
    f.activity(true);
    oldCall(f, 'while-speaking');
    f.transcript('user', 'No, let the other team do it');
    f.activity(false);
    f.time.advance(3000);
    oldCall(f, 'after-speech');
    f.time.advance(4999);
    expect(f.steering).toEqual([]);
    f.time.advance(1);
    expect(f.steering).toHaveLength(1);
    expect(f.recoveries()[0]?.data).toMatchObject({ pendingWork: true, latencyMs: 8000 });
    oldCall(f, 'later');
    f.transcript('user', 'late tail');
    f.time.advance(30000);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('running work without a new request or after an answer gets no reminder', () => {
  const f = setup();
  try {
    working(f);
    f.time.advance(30000);
    f.transcript();
    f.time.advance(2000);
    f.transcript('assistant', 'On it');
    f.time.advance(30000);
    expect(f.steering).toEqual([]);
    expect(f.recoveries()).toEqual([]);
  } finally {
    f.done();
  }
});

test.each([
  { atStart: true, atTranscript: false, reminders: 1 },
  { atStart: false, atTranscript: true, reminders: 0 },
])('the work state at speech start decides, not at the transcript: %j', (turn) => {
  const f = setup();
  try {
    const state = working(f);
    state.work = turn.atStart;
    f.activity(true);
    state.work = turn.atTranscript;
    f.transcript();
    f.activity(false);
    oldCall(f, 'during-turn');
    f.time.advance(30000);
    expect(f.steering).toHaveLength(turn.reminders);
  } finally {
    f.done();
  }
});

test('an earlier call announced before the delayed transcript leaves the request waiting', () => {
  const f = setup();
  try {
    working(f);
    oldCall(f, 'before-transcript');
    f.transcript();
    f.time.advance(8000);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test.each([
  { work: true, reminders: 1 },
  { work: false, reminders: 0 },
])('without local activity the first transcript decides: %j', ({ work, reminders }) => {
  const f = setup();
  try {
    working(f).work = work;
    f.transcript();
    oldCall(f, 'during-turn');
    f.time.advance(30000);
    expect(f.steering).toHaveLength(reminders);
  } finally {
    f.done();
  }
});

test('a tool request satisfies the reply wait even after the tool finishes', () => {
  const f = setup();
  try {
    f.transcript();
    f.time.advance(3000);
    f.emit({
      type: 'toolRequested',
      providerGen: f.state().providerGen,
      callId: 'tool',
      callScope: 'fixture',
      responseId: 'response',
      name: 'read',
      arguments: '{}',
    });
    f.time.advance(30000);
    expect(f.steering).toEqual([]);
    expect(f.recoveries()).toEqual([]);
  } finally {
    f.done();
  }
});

test('late user fragments after an answer cannot rearm the same turn', () => {
  const f = setup();
  try {
    f.activity(true);
    f.transcript();
    f.activity(false);
    f.transcript('assistant', 'The answer');
    f.time.advance(1000);
    f.transcript('user', 'late tail');
    f.time.advance(8000);
    expect(f.steering).toEqual([]);
    f.activity(true);
    f.transcript('user', 'A new request');
    f.activity(false);
    f.time.advance(8000);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test.each(['hangup', 'providerClosed'] as const)(
  'a held recovery reservation cannot survive %s into the next call',
  (kind) => {
    const f = setup();
    try {
      f.transcript();
      f.time.advance(8000);
      expect(f.steering).toHaveLength(1);
      if (kind === 'hangup') f.relay.receive(f.client.link, JSON.stringify({ type: 'finish' }));
      else f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'remote_hangup' });
      f.time.advance(10000);
      expect(f.steering).toHaveLength(1);
      const next = f.newClient();
      f.hello(next, { newStart: true });
      f.transcript();
      f.time.advance(8000);
      expect(f.steering).toHaveLength(2);
    } finally {
      f.done();
    }
  },
);

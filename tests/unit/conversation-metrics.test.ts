import { expect, test } from 'bun:test';
import { RelayLive } from '../fixtures/relay-live';
import { conversationId, effectiveConfig, usageReport } from '@ovh/core';
import type { Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ConversationUsage } from '@ovh/core/contracts';
import { conversationApi } from '../../packages/server/src/ingress/conversation-api';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { GeminiUsage } from '../../packages/live/src/gemini-usage';
import { voiceUsage } from '../../packages/server/src/bootstrap/live-usage';
import { CallGuard } from '../../packages/server/src/ingress/call-guard';
import { digest, fixture } from './relay-fixture';
import { virtualTime } from './time';
import { clock, database, harness } from './helpers';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';

const metricsPath = (id: string) =>
  new Request('http://localhost/v1/conversations/' + id + '/usage');

test('only the viewed conversation contributes costs even when all its receipts are off the first page', async () => {
  const { store, db } = harness();
  try {
    const a = store.create('/workspace').id;
    const b = store.create('/workspace').id;
    const foreign = store.create('/other').id;
    const api = conversationApi({
      store,
      folder: '/workspace',
      control: { current: () => b, select() {}, remove() {} },
      transport: 'websocket',
    });
    const direct = {
      source: 'text',
      provider: 'fixture',
      model: 'same',
      payer: 'operator',
      executionRoute: 'direct_model_api',
    } as const;
    for (let i = 0; i < 111; i++)
      store.usage.record('b' + i, { ...direct, sessionId: b }, { requests: 1, usd: 0.125 });
    store.usage.record('z1', { ...direct, sessionId: a }, { requests: 1, usd: 0.5 });
    store.usage.record(
      'z2',
      {
        ...direct,
        sessionId: a,
        source: 'agent',
        payer: 'external',
        executionRoute: 'agent_managed',
      },
      { requests: 1, usd: 100 },
    );
    store.usage.record('z3', { ...direct, sessionId: b, source: 'tool' }, { requests: 1 });
    const range = { from: clock.now(), until: '2026-12-11T00:00:00.000Z', offset: 0 };
    const installation = usageReport(db, range);
    expect(installation.knownUsd).toBe(14.375);
    expect(installation.complete).toBe(false);
    expect(installation.evidence.some(({ sessionId }) => sessionId === a)).toBe(false);
    const sender = { principal: 'fixture', valid: () => true };
    const response = (await api(metricsPath(conversationId(a)), sender))!;
    expect(response.status).toBe(200);
    const payload = (await response.json()) as ConversationUsage;
    expect(JSON.stringify(payload)).not.toContain(b);
    expect(payload).toMatchObject({
      costs: {
        knownUsd: 0.5,
        complete: true,
        totals: [
          { source: 'text', payer: 'operator', executionRoute: 'direct_model_api' },
          { source: 'agent', payer: 'external', executionRoute: 'agent_managed' },
        ],
      },
    });
    store.usage.record('a-gap', { ...direct, sessionId: a }, { requests: 1 });
    const withGap = (await api(metricsPath(conversationId(a)), sender))!;
    expect(await withGap.json()).toMatchObject({ costs: { knownUsd: 0.5, complete: false } });
    expect(api(metricsPath(conversationId(foreign)), sender)).rejects.toThrow(
      'Conversation not found',
    );
  } finally {
    store.close();
  }
});

test('the most recent call duration resets at takeover but not at a valid resume', () => {
  const f = fixture({ idle: { maxCallSeconds: 0, safetyCloseAfterSeconds: 0 } });
  try {
    const first = f.client('fixture');
    f.hello(first);
    f.time.advance(15000);
    f.relay.close();
    f.time.advance(10000);
    const second = f.client('fixture');
    f.hello(second);
    const secondId = f.relay.describeCall('fixture')?.id;
    f.time.advance(10000);
    f.relay.detach(second.link);
    expect(f.store.voice.calls.total(f.state().id)).toMatchObject({
      durationMs: 25000,
      complete: false,
      active: false,
    });
    f.time.advance(2000);
    expect(f.store.voice.calls.total(f.state().id)).toMatchObject({
      durationMs: 25000,
      complete: false,
      active: false,
    });
    const resume = f.client('fixture');
    f.hello(resume, { resumeToken: second.controls()[0]!.resumeToken });
    expect(f.relay.describeCall('fixture')).toMatchObject({ id: secondId, durationSeconds: 12 });
    f.emit({
      type: 'transportRenewed',
      providerGen: f.state().providerGen,
      phase: 'started',
      reason: 'go_away',
      droppedInputMs: 0,
    });
    f.emit({
      type: 'transportRenewed',
      providerGen: f.state().providerGen,
      phase: 'completed',
      reason: 'go_away',
      droppedInputMs: 0,
    });
    expect(f.relay.describeCall('fixture')).toMatchObject({ id: secondId, durationSeconds: 12 });
    f.time.advance(8000);
    const takeover = f.client('fixture');
    f.hello(takeover);
    f.time.advance(3000);
    const id = f.state().id;
    const displayed = f.relay.describeCall('fixture');
    expect(displayed?.id).not.toBe(secondId);
    expect(displayed?.durationSeconds).toBe(3);
    const report = sessionReport(
      f.store.events(0, undefined, id),
      effectiveConfig([], false).values.profile,
      { asOf: f.time.clock.now() },
    );
    expect(report.call?.durationMs).toBe(3000);
    expect(f.store.voice.calls.total(id)).toMatchObject({ durationMs: 38000, complete: true });
    f.relay.close();
    f.time.advance(10000);
    expect(f.store.voice.calls.total(id)).toMatchObject({ durationMs: 38000, complete: true });
  } finally {
    f.done();
  }
});

test('a valid resume after process loss retains call identity and excludes the unobserved interval', () => {
  const db = database();
  try {
    const time = virtualTime();
    const { store } = harness(db, time.clock);
    const { id } = store.create('/workspace');
    const profile = {
      ...effectiveConfig([], false).values.profile,
      idle: { maxCallSeconds: 0, safetyCloseAfterSeconds: 0 },
    };
    const link = { caller: 'fixture', send: () => true, close() {} };
    const guard = (owner: Store, timeline: ReturnType<typeof virtualTime>, token: string) =>
      new CallGuard(
        {
          store: owner,
          profile,
          sessionId: id,
          scheduler: timeline.scheduler,
          live: new RelayLive(),
          token: () => token,
        },
        { signal() {}, end() {} },
      );
    const first = guard(store, time, 'first-call');
    const initial = store.claimVoice(
      id,
      0,
      { token: 'first-resume', callId: 'first-call' },
      digest,
    );
    first.claim(link, initial.resumed);
    time.advance(40000);
    expect(store.voice.calls.total(id)).toMatchObject({ durationMs: 40000, complete: true });

    // The old scheduler is lost. The last durable checkpoint predates the restart.
    const later = virtualTime();
    later.advance(100000);
    const restarted = harness(db, later.clock).store;
    expect(restarted.voice.calls.total(id)).toMatchObject({ durationMs: 30000, complete: false });
    restarted.recordEvent(id, 'server.started', {});
    const next = guard(restarted, later, 'different-id');
    const claim = restarted.claimVoice(
      id,
      initial.session.clientGen,
      {
        token: 'second-resume',
        callId: 'different-id',
        resumeToken: 'first-resume',
      },
      digest,
    );
    expect(claim.resumed).toBe(true);
    next.claim(link, claim.resumed);
    later.advance(8000);
    expect(next.describe(link.caller, 'ready')).toMatchObject({
      id: 'first-call',
      durationSeconds: 38,
    });
    expect(restarted.voice.calls.total(id)).toMatchObject({
      durationMs: 38000,
      complete: false,
      active: true,
    });
    const report = sessionReport(restarted.events(0, undefined, id), profile, {
      asOf: later.clock.now(),
    });
    expect(report.call?.durationMs).toBe(38000);
    next.close();
    expect(restarted.voice.calls.total(id)).toMatchObject({
      durationMs: 38000,
      complete: false,
      active: false,
    });
    expect(later.pending).toBe(0);
  } finally {
    db.close();
  }
});

test('schema 5 upgrades retained call intervals and marks an interrupted call', () => {
  const db = database();
  try {
    initializeVersionedSchema(
      db,
      migrations.filter(({ version }) => version <= 5),
    );
    const id = parseId('ses', 'ses_00000000000000000000000001');
    const at = (second: number) =>
      new Date(Date.parse(clock.now()) + second * 1000 + 123).toISOString();
    db.query('INSERT INTO sessions VALUES (?,?,?)').run(id, '/workspace', '{}');
    db.query(
      'INSERT INTO conversations (session_id,title,created_at,activity_at) VALUES (?,?,?,?)',
    ).run(id, '', at(0), at(0));
    const events = [
      ['call.started', 1],
      ['call.client', 2],
      ['voice.finished', 16],
      ['call.started', 25],
      ['call.client', 28],
      ['server.started', 90],
    ] as const;
    for (const [type, second] of events)
      db.query('INSERT INTO events(session_id,time,value) VALUES (?,?,?)').run(
        id,
        at(second),
        JSON.stringify({ type }),
      );
    const { store } = harness(db, { now: () => at(100) });
    const conversation = store.conversations.get('/workspace', conversationId(id));
    expect(store.voice.calls.total(conversation.sessionId)).toEqual({
      durationMs: 18000,
      complete: false,
      active: false,
    });
    expect(store.usage.conversation(conversation.sessionId, conversation.createdAt)).toMatchObject({
      complete: false,
      knownUsd: null,
    });
  } finally {
    db.close();
  }
});

test.each([
  {
    name: 'input only',
    value: { inputTokens: 12 },
    measured: ['inputTokens'],
    inputTokens: 12,
    outputTokens: 0,
  },
  {
    name: 'output only',
    value: { outputTokens: 12 },
    measured: ['outputTokens'],
    inputTokens: 0,
    outputTokens: 12,
  },
  {
    name: 'explicit zero input',
    value: { inputTokens: 0, outputTokens: 12 },
    measured: ['inputTokens', 'outputTokens'],
    inputTokens: 0,
    outputTokens: 12,
  },
  {
    name: 'explicit zero output',
    value: { inputTokens: 12, outputTokens: 0 },
    measured: ['inputTokens', 'outputTokens'],
    inputTokens: 12,
    outputTokens: 0,
  },
  {
    // Gemini reports running totals, so a count that a total leaves out is zero.
    name: 'Gemini totals without an output count',
    value: new GeminiUsage().report(
      {
        total_tokens: 12,
        total_input_tokens: 12,
        input_tokens_by_modality: [{ modality: 'audio', tokens: 12 }],
      },
      'gemini-live-1',
    )!,
    measured: ['inputTokens', 'outputTokens', 'totalTokens'],
    inputTokens: 12,
    outputTokens: 0,
  },
])(
  'conversation usage distinguishes reportable token directions: $name',
  ({ value, ...expected }) => {
    const { store } = harness();
    try {
      const sessionId = store.create('/workspace').id;
      const model = 'gemini-live-1';
      const owner = {
        sessionId,
        providerGen: 1,
        source: 'voice',
        provider: 'gemini-live',
        model,
        payer: 'operator',
        executionRoute: 'direct_model_api',
      } as const;
      store.usage.openVoice(owner, null);
      const observe = voiceUsage(store, sessionId, {
        adapter: owner.provider,
        usdPerMinute: null,
        usageEstimateKnown: true,
      });
      observe({ type: 'usage', providerGen: 1, reporting: 'delta', estimate: true, ...value });
      const usage = store.usage.conversation(sessionId, clock.now());
      expect(usage.totals).toMatchObject([
        {
          measured: expected.measured,
          inputTokens: expected.inputTokens,
          outputTokens: expected.outputTokens,
        },
      ]);
    } finally {
      store.close();
    }
  },
);

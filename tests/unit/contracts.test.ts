import { taskText } from '@ovh/core';
import { expect, test } from 'bun:test';
import {
  effectiveConfig,
  parseConfig,
  parseConnection,
  parseEvent,
  parseRecord,
  parseSession,
  parseExternal,
  externalEnvelope,
  profileText,
  Tokens,
} from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { FakeAgent } from '@ovh/agents';
import { EmptyTools } from '@ovh/tools';
import { clock, harness } from './helpers';
import incomplete from '../fixtures/incomplete-record-fields.json';

const id = (prefix: string) => `${prefix}_${'0'.repeat(26)}`;
test('schema and branded ID boundaries reject invalid wire data', () => {
  expect(() => parseId('task', id('msg'))).toThrow('Invalid');
  expect(String(parseId('task', id('task')))).toBe(id('task'));
  expect(() => parseConfig({ config_version: 1, surprise: true })).toThrow('configuration');
  expect(() => parseConfig({ config_version: 2 })).toThrow('configuration');
  expect(() => parseConnection({ kind: 'client', extra: 1 })).toThrow();
  expect(parseConnection({ kind: 'backend' })).toEqual({ kind: 'backend' });
  expect(() =>
    parseExternal({
      source: 'test',
      kind: 'result',
      id: 'test',
      time: '2026-99-99T12:00:00Z',
      text: 'test',
    }),
  ).toThrow();
  for (const parse of [parseEvent, parseRecord, parseSession, parseExternal])
    expect(() => parse({})).toThrow('Invalid');
});
test('configuration names an unknown field and never its value', () => {
  expect(() => parseConfig({ config_version: 1, auth: { token: 'fixture-value' } })).toThrow(
    /^Invalid configuration: unknown field auth\.token$/,
  );
  expect(() => parseConfig({ config_version: 1, surprise: true })).toThrow(
    /^Invalid configuration: unknown field surprise$/,
  );
});
test('configuration accepts the retired reply bridge key without accepting other invalid auth fields', () => {
  expect(
    parseConfig({ config_version: 1, auth: { mode: 'token', reply_bridge_token_id: 'retired' } })
      .auth,
  ).toEqual({ mode: 'token' });
  expect(() => parseConfig({ config_version: 1, auth: null })).toThrow('configuration');
  expect(() => parseConfig({ config_version: 1, auth: 'token' })).toThrow('configuration');
});
test('current session, task and attempt contracts require complete records', () => {
  const { store } = harness();
  const session = store.resume('/test');
  const task = {
    id: parseId('task', id('task')),
    sessionId: session.id,
    conversationId: session.conversationId,
    state: 'completed' as const,
    data: { agent: 'worker', title: 'Run checks', finishedAt: clock.now() },
  };
  const attempt = {
    id: parseId('att', id('att')),
    sessionId: session.id,
    state: 'pending' as const,
    data: {
      messageId: parseId('msg', id('msg')),
      callId: '',
      providerGen: 0,
      playbackEpoch: 0,
      createdAt: clock.now(),
    },
  };
  const omit = (value: object, key: string) =>
    Object.fromEntries(Object.entries(value).filter(([field]) => field !== key));
  expect(parseSession(session)).toEqual(session);
  expect(parseRecord(task)).toEqual(task);
  expect(parseRecord(attempt)).toEqual(attempt);
  for (const key of incomplete.session) expect(() => parseSession(omit(session, key))).toThrow();
  for (const key of incomplete.task) expect(() => parseRecord(omit(task, key))).toThrow();
  for (const key of incomplete.taskData)
    expect(() => parseRecord({ ...task, data: omit(task.data, key) })).toThrow();
  for (const key of incomplete.attemptData)
    expect(() => parseRecord({ ...attempt, data: omit(attempt.data, key) })).toThrow();
  expect(
    parseRecord({ ...task, state: 'running', data: omit(task.data, 'finishedAt') }),
  ).toMatchObject({
    state: 'running',
  });
  store.close();
});
test('configuration precedence preserves per-leaf provenance and replaces arrays', () => {
  const config = effectiveConfig(
    [
      {
        name: 'global',
        value: { config_version: 1, server: { port: 1 }, trusted_folders: ['/a'] },
      },
      {
        name: 'profile',
        value: {
          config_version: 1,
          server: { port: 2 },
          profile: { live: { adapters: { 'gpt-live': { model: 'fixture' } } } },
        },
      },
      {
        name: 'project',
        value: { config_version: 1, server: { port: 3 }, trusted_folders: ['/b'] },
      },
      { name: 'command-line', value: { config_version: 1, server: { port: 4 } } },
    ],
    true,
  );
  expect(config.values.server).toEqual({
    host: '127.0.0.1',
    port: 4,
    api_scope: 'loopback',
    api_port: 0,
    audio_websocket_idle_seconds: 60,
  });
  expect(config.values.trusted_folders).toEqual(['/b']);
  expect(config.origins['server.port']).toBe('command-line');
  expect(config.origins['profile.live.adapters.gpt-live.model']).toBe('profile');
  expect(config.origins['server.host']).toBe('defaults');
});
test('external content is validated and logged before the fake provider sees it', () => {
  const { store } = harness();
  const session = store.resume('/project');
  const input = {
    source: 'agent:test',
    kind: 'result',
    id: id('msg'),
    time: '2026-12-10T12:00:00Z',
    text: 'result',
  };
  const envelope = externalEnvelope(store, session.id, input);
  expect(store.events(0).at(-1)?.type).toBe('external.input');
  const live = new FakeLive();
  expect(() => live.inject(envelope, 'silent')).toThrow('disconnected');
  live.connect({
    instructions: profileText('test'),
    history: [
      { role: 'user', text: 'hello' },
      { role: 'assistant', text: 'hi' },
    ],
    providerGen: 1,
  });
  expect(live.history.map((item) => item.role)).toEqual(['user', 'assistant']);
  live.inject(envelope, 'silent');
  live.submitToolResult(id('call'), envelope);
  expect(live.received).toEqual([envelope, envelope]);
  expect(live.accepts(1)).toBe(true);
  expect(live.accepts(0)).toBe(false);
  live.cancelResponse();
  live.close();
  expect(live.accepts(1)).toBe(false);
  store.close();
});
test('fake agent retries preserve task identity, cancellation remains requested', () => {
  const agentId = parseId('agt', id('agt'));
  const taskId = parseId('task', id('task'));
  const backend = new FakeAgent(agentId);
  const input = {
    agentId,
    taskId,
    sessionId: parseId('ses', id('ses')),
    conversationId: parseId('conv', id('conv')),
    prompt: taskText('test'),
    idempotencyKey: 'key',
  };
  expect(backend.listAgents()).toEqual([agentId]);
  expect(backend.submit(input)).toEqual(
    backend.submit({ ...input, taskId: parseId('task', 'task_' + '1'.repeat(26)) }),
  );
  expect(backend.status(taskId)).toBe('accepted');
  expect(backend.cancel(taskId)).toBe('requested');
  expect(backend.status(taskId)).toBe('cancel_requested');
  backend.close();
  expect(backend.status(taskId)).toBe('unknown');
  expect(backend.cancel(taskId)).toBe('requested');
  expect(() =>
    backend.submit({ ...input, agentId: parseId('agt', 'agt_' + '1'.repeat(26)) }),
  ).toThrow('Unknown');
  expect(() => new EmptyTools().invoke('bash', null)).toThrow('unavailable');
});
test('tokens store only digests and bind each bearer to a sender', () => {
  const { store, db, ids } = harness();
  const tokens = new Tokens(db, { hash: (text) => `digest:${text.length}` }, ids);
  expect(() => tokens.register('short', 'sender')).toThrow('32');
  expect(() => tokens.register('x'.repeat(32), '')).toThrow('sender');
  tokens.register('x'.repeat(32), 'agent:test');
  expect(tokens.sender('x'.repeat(32))).toBe('agent:test');
  expect(tokens.sender('unknown')).toBeUndefined();
  expect(db.query('SELECT digest FROM issued_tokens').get()).toEqual({ digest: 'digest:32' });
  store.close();
});

test('token submission grants are explicit and default to no submission', () => {
  const { db, store, ids } = harness();
  const tokens = new Tokens(db, { hash: (text) => `digest:${text.length}` }, ids);
  const reader = tokens.register('x'.repeat(32), 'sender');
  expect(tokens.access('x'.repeat(32))).toEqual({ owner: reader, submit: false });
  expect(tokens.access('unknown')).toBeUndefined();
  expect(() => tokens.register('x'.repeat(32), 'oauth:client')).toThrow('reserved');
  expect(() => tokens.register('x'.repeat(32), 'local')).toThrow('reserved');
  const writer = tokens.register('y'.repeat(33), 'sender', true);
  expect(tokens.access('y'.repeat(33))).toEqual({ owner: writer, submit: true });
  const rows = db
    .query('SELECT digest,sender,agent_submit FROM issued_tokens ORDER BY digest')
    .all();
  expect(rows).toEqual([
    { digest: 'digest:32', sender: 'sender', agent_submit: 0 },
    { digest: 'digest:33', sender: 'sender', agent_submit: 1 },
  ]);
  store.close();
});

test('only the active configured token is accepted and a revoked value stays disabled at restart', () => {
  const { db, store, ids } = harness();
  const hash = (text: string) => `digest:${text[0]}`;
  const previous = 'a'.repeat(32);
  const replacement = 'b'.repeat(32);
  const tokens = new Tokens(db, { hash }, ids);
  db.exec('CREATE TABLE tokens (digest TEXT PRIMARY KEY, sender TEXT, agent_submit INTEGER)');
  db.query('INSERT INTO tokens(digest,sender,agent_submit) VALUES(?,?,?)').run(
    hash(previous),
    'configured',
    0,
  );
  expect(tokens.credential(previous)).toBeUndefined();
  tokens.configure(previous);
  expect(tokens.credential(previous)?.submit).toBe(false);
  tokens.configure(replacement);
  expect(tokens.credential(previous)).toBeUndefined();
  expect(tokens.credential(replacement)?.sender).toBe('configured');
  tokens.revoke('configured');
  const restarted = new Tokens(db, { hash }, ids);
  restarted.configure(replacement);
  expect(restarted.credential(replacement)).toBeUndefined();
  expect(restarted.list()).toEqual([]);
  store.close();
});

test('token administration rejects invalid targets and preserves the active token on a failed rotation', () => {
  const { db, store, ids } = harness();
  const tokens = new Tokens(db, { hash: (text) => `digest:${text[0]}` }, ids);
  const issued = 'z'.repeat(32);
  try {
    expect(() => tokens.configure('short')).toThrow('32 characters');
    tokens.configure('c'.repeat(32));
    expect(tokens.list()).toEqual([{ id: 'configured', sender: 'configured', submit: false }]);
    expect(() => tokens.rotate('configured', 'r'.repeat(32))).toThrow('Token ID not found');
    expect(() => tokens.revoke('missing')).toThrow('Token ID not found');
    tokens.register(issued, 'sender', true);
    const id = tokens.list().find((entry) => entry.sender === 'sender')!.id;
    expect(() => tokens.rotate(id, issued)).toThrow('Invalid replacement token');
    expect(() => tokens.rotate(id, 'short')).toThrow('Invalid replacement token');
    expect(tokens.credential(issued)?.submit).toBe(true);
    tokens.configure(undefined);
    expect(tokens.list().map((entry) => entry.id)).toEqual([id]);
  } finally {
    store.close();
  }
});

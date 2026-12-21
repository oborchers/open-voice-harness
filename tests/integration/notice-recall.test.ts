import { afterEach, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { conversationId, ProjectInbox } from '@ovh/core';
import type { ConversationSelection, MessageView, Session } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { configuration, createToken } from '@ovh/server';
import { digest, identity } from '../../packages/server/src/platform/runtime';
import { grantFixtureMessages } from '../fixtures/message-access';
import { startTestRuntime } from '../fixtures/runtime';
import { createRuntimeDatabase, migrationBackups } from '../fixtures/runtime-database';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
const input = { view: 'shared_notices', topic: null, id: null, offset: null } as const;

function launch(options: ReturnType<typeof workspace>) {
  let calls = 0;
  const runtime = startTestRuntime(options, {
    textModel: {
      turn() {
        calls++;
        throw new Error('Unexpected model request');
      },
    },
  });
  cleanup.push(() => runtime.close());
  return { runtime, calls: () => calls };
}

test('REST, MCP and the unchanged generic webhook publish untagged notices available after restart', async () => {
  const options = workspace();
  const token = createToken(options, 'Planner');
  const app = launch(options);
  const origin = app.runtime.messages.ports.sessionId;
  grantFixtureMessages(options, token, origin);
  const response = await fetch(new URL('/v1/conversations?reuseEmpty=false', app.runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': 'new' },
  });
  expect(response.status).toBe(200);
  const b = ((await response.json()) as ConversationSelection).conversation.sessionId;
  const post = (path: string, value: object) =>
    fetch(new URL(path, app.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(value),
    });
  const direct = await post('/v1/messages/notify', {
    sender: 'Planner',
    priority: 'silent',
    text: 'Today in Mainz.',
  });
  expect(direct.status).toBe(200);
  const rest = (await direct.json()) as MessageView;
  const mcp = await rpc(
    app.runtime.url,
    'tools/call',
    {
      name: 'notify',
      arguments: { sender: 'Planner', priority: 'silent', text: 'Train leaves at 10.' },
    },
    false,
    { Authorization: `Bearer ${token}` },
  );
  expect(mcp.error).toBeUndefined();
  const tool = mcp.result['structuredContent'] as MessageView;
  const hook = await post('/v1/webhooks/notify', {
    event_id: 'weather-1',
    text: 'Clear skies today.',
  });
  expect(hook.status).toBe(200);
  const receipt = (await hook.json()) as { message_id: string };
  expect(receipt).toEqual({ message_id: receipt.message_id });
  expect(app.calls()).toBe(0);
  const reader = new ProjectInbox(app.runtime.messages);
  expect(reader.read(input)).toMatchObject({
    items: [
      { id: receipt.message_id, topic: null, source: 'Planner' },
      { id: tool.message.id, topic: null, sourceRef: tool.details.sourceRef },
      { id: rest.message.id, topic: null, sourceRef: rest.details.sourceRef },
    ],
  });
  app.runtime.close();
  const restarted = launch(options);
  expect(restarted.runtime.messages.ports.sessionId).toBe(b);
  expect(
    new ProjectInbox(restarted.runtime.messages).read({ ...input, id: receipt.message_id }),
  ).toMatchObject({
    available: true,
    text: 'Clear skies today.',
    origin: { conversationId: conversationId(origin) },
  });
  expect(restarted.calls()).toBe(0);
});

test('version-eight notices without standalone or topic keep previous-routing access through upgrade and restart', () => {
  const options = workspace();
  const configured = configuration(options);
  // Use the owning runtime's normal state location and backup path.
  mkdirSync(dirname(configured.statePath), { recursive: true });
  const legacy = createRuntimeDatabase(configured.statePath, 8);
  const now = new Date().toISOString();
  const a = parseId('ses', identity.next('ses'));
  const b = parseId('ses', identity.next('ses'));
  const id = parseId('msg', identity.next('msg'));
  const principal = 'token:legacy-fixture';
  try {
    for (const session of [a, b]) {
      const value: Session = {
        id: session,
        folder: options.cwd,
        state: 'created',
        clientGen: 0,
        providerGen: 0,
        backendGen: 0,
        playbackEpoch: 0,
        conversationId: conversationId(session),
      };
      legacy
        .query('INSERT INTO sessions VALUES(?,?,?)')
        .run(session, options.cwd, JSON.stringify(value));
      legacy
        .query('INSERT INTO conversations(session_id,title,created_at,activity_at) VALUES(?,?,?,?)')
        .run(session, 'Old conversation', now, now);
    }
    legacy.query('INSERT INTO selected_conversations VALUES(?,?)').run(options.cwd, b);
    legacy
      .query('INSERT INTO issued_tokens VALUES(?,?,?,?,?)')
      .run('legacy-fixture', digest.hash('simulated-legacy-token-value-12345678'), 'Planner', 0, 0);
    legacy.query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)').run(
      id,
      a,
      JSON.stringify({
        id,
        sessionId: a,
        state: 'accepted',
        data: {
          type: 'notify',
          principal,
          sender: 'Planner',
          sourceRef: 'source_22222222222222222222222222222222',
          priority: 'silent',
          text: 'Today in Mainz.',
          createdAt: now,
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      }),
    );
  } finally {
    legacy.close();
  }
  const app = launch(options);
  const read = () => new ProjectInbox(app.runtime.messages).read({ ...input, id });
  expect(read()).toMatchObject({
    available: true,
    source: 'Planner',
    sourceRef: 'source_22222222222222222222222222222222',
    time: now,
    topic: null,
    validity: 'current',
    text: 'Today in Mainz.',
    origin: { conversationId: conversationId(a) },
  });
  expect(migrationBackups(configured.statePath)).toHaveLength(1);
  expect(app.runtime.store.messageAccess.inTransition(principal)).toBe(true);
  expect(app.runtime.messages.get(id).details.standalone).toBeUndefined();
  app.runtime.close();
  const restarted = launch(options);
  const inbox = new ProjectInbox(restarted.runtime.messages);
  expect(inbox.read({ ...input, id })).toMatchObject({ available: true });
  restarted.runtime.store.messageAccess.setMode('restricted');
  for (const view of ['shared_notices', 'notice_history'] as const)
    expect(inbox.read({ ...input, view, id })).toMatchObject({ available: false });
  expect(app.calls() + restarted.calls()).toBe(0);
});

import { answerArgs } from '../fixtures/tool-args';
import { grantFixtureMessages } from '../fixtures/message-access';
import { version as buildVersion } from '../../package.json';
import { afterEach, expect, test } from 'bun:test';
import type { MessageView } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { cleanup, workspace, launch } from './mcp-helpers';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);
interface Reply {
  result: { structuredContent: MessageView; taskId?: string };
}
function fixture() {
  const options = workspace('[auth]\nmode="token"');
  const token = createToken(options, 'classic-client');
  const other = createToken(options, 'classic-client');
  const app = launch(options);
  for (const bearer of [token, other])
    grantFixtureMessages(options, bearer, app.messages.ports.sessionId);
  async function post(
    method: string,
    params: object = {},
    version: string | null = '2025-06-18',
    headers: Record<string, string> = {},
  ) {
    return fetch(app.url + 'mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        ...(version ? { 'MCP-Protocol-Version': version } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }
  return { app, token, other, post };
}
const initialize = (protocolVersion: string) => ({
  protocolVersion,
  capabilities: {},
  clientInfo: { name: 'classic-client', version: '1' },
});

test('classic revisions negotiate and use durable messages through the authenticated server', async () => {
  const { app, post } = fixture();
  for (const version of ['2025-03-26', '2025-06-18', '2025-11-25']) {
    expect(await (await post('initialize', initialize(version), null)).json()).toMatchObject({
      result: {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { version: buildVersion },
      },
    });
    const catalog = (await (await post('tools/list', {}, version)).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(catalog.result.tools.map((tool) => tool.name)).toContain('notify');
    expect(catalog.result.tools.map((tool) => tool.name)).toContain('ask');
    const notify = (await (
      await post(
        'tools/call',
        { name: 'notify', arguments: { text: version, priority: 'silent' } },
        version,
      )
    ).json()) as Reply;
    expect(notify.result.structuredContent.details.sender).toBe('classic-client');
    const ask = (await (
      await post(
        'tools/call',
        {
          name: 'ask',
          arguments: { question: 'Which branch?', idempotency_key: version, wait_seconds: 0 },
        },
        version,
      )
    ).json()) as Reply;
    const id = ask.result.structuredContent.message.id;
    await app.tools.invoke('answer', answerArgs(id, { text: 'main' }));
    expect(
      await (
        await post('tools/call', { name: 'messages/get', arguments: { message_id: id } }, version)
      ).json(),
    ).toMatchObject({
      result: {
        structuredContent: {
          message: { state: 'answered' },
          details: { answer: { text: 'main' } },
        },
      },
    });
  }
  expect(await (await post('initialize', initialize('unknown'), null)).json()).toMatchObject({
    result: { protocolVersion: '2025-11-25' },
  });
  expect((await post('ping', {}, null)).status).toBe(200);
});

test('classic clients cannot cross authentication, Origin, ownership or July Tasks boundaries', async () => {
  const { post, other, app } = fixture();
  expect(
    (await post('initialize', initialize('2025-06-18'), null, { Authorization: 'Bearer invalid' }))
      .status,
  ).toBe(401);
  expect(
    (
      await post('initialize', initialize('2025-06-18'), null, {
        Origin: 'https://foreign.invalid',
      })
    ).status,
  ).toBe(403);
  expect((await post('tools/list', {}, 'unknown')).status).toBe(400);
  expect((await post('initialize', {})).status).toBe(400);
  expect((await post('tasks/get', { taskId: 'made-up' })).status).toBe(400);
  expect(
    (await post('tools/call', { name: 'notify', arguments: { text: '', priority: 'silent' } }))
      .status,
  ).toBe(200);
  expect(app.messages.list()).toHaveLength(0);
  const ask = (await (
    await post('tools/call', {
      name: 'ask',
      arguments: { question: 'Owner?', idempotency_key: 'owner' },
      _meta: {
        'io.modelcontextprotocol/clientCapabilities': {
          extensions: { 'io.modelcontextprotocol/tasks': {} },
        },
      },
    })
  ).json()) as Reply;
  expect(ask.result.taskId).toBeUndefined();
  const message_id = ask.result.structuredContent.message.id;
  for (const name of ['messages/get', 'messages/cancel']) {
    expect(
      await (
        await post('tools/call', { name, arguments: { message_id } }, '2025-06-18', {
          Authorization: `Bearer ${other}`,
        })
      ).json(),
    ).toHaveProperty('error');
  }
  expect(
    (
      await post(
        'tools/call',
        { name: 'notify', arguments: { text: 'Rejected', priority: 'silent' } },
        null,
        { 'Mcp-Method': 'tools/call' },
      )
    ).status,
  ).toBe(400);
  expect(app.messages.list()).toHaveLength(1);
});

test('classic one-way messages acknowledge notifications and client replies without a response body', async () => {
  const { app, token } = fixture();
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'MCP-Protocol-Version': '2025-06-18',
  };
  const accepted = [
    { method: 'notifications/initialized' },
    { method: 'notifications/cancelled', params: { requestId: 7, reason: 'Done' } },
    { method: 'notifications/roots/list_changed' },
    { id: 7, result: {} },
    { id: 'reply', error: { code: -32601, message: 'Method not found' } },
  ];
  for (const body of accepted) {
    const response = await fetch(app.url + 'mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  }
  for (const body of [
    { method: 'notifications/custom' },
    { id: 7 },
    { id: null, result: {} },
    { id: 7, result: [] },
    { id: 7, error: {} },
  ]) {
    const response = await fetch(app.url + 'mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    expect(response.status).toBe(400);
  }
  expect(app.messages.list()).toHaveLength(0);
});

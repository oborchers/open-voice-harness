import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type { JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { post } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const secret = 'SECRET-CONTENT';
const notice = { sender: 'desk', text: secret, priority: 'silent' };
const cases = [
  [{ sender: 'desk', priority: 'silent' }, 'missing required field "text" in arguments'],
  [{ ...notice, topic: secret.repeat(9) }, 'field /topic must NOT have more than 80 characters'],
  [{ ...notice, urgency: secret }, 'unknown field "urgency" in arguments; allowed fields: '],
] as const;

function app() {
  const options = workspace('');
  const token = createToken(options, 'desk');
  const runtime = start(options);
  cleanup.push(() => runtime.close());
  const auth = { Authorization: `Bearer ${token}` };
  const rest = (path: string, body?: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method: body ? 'POST' : 'GET',
      headers: { ...auth, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const tool = async (name: string, args: JsonValue) => {
    const params = { name, arguments: args };
    const response = await post(runtime.url, 'tools/call', params, false, auth);
    return (await response.json()) as {
      result?: { structuredContent: { error?: string }; isError: boolean };
      error?: { code: number; message: string };
    };
  };
  const rejected = () => runtime.store.events(0).filter(({ type }) => type === 'input.rejected');
  return { runtime, rest, tool, rejected };
}

test('a missing, a too long and an unknown field are named over REST and MCP', async () => {
  const s = app();
  for (const [body, reason] of cases) {
    const response = await s.rest('v1/messages/notify', body);
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as { error: string };
    expect(error).toStartWith(`Invalid notification: ${reason}`);

    const call = await s.tool('notify', body);
    expect(call.error?.code).toBe(-32602);
    expect(call.error?.message).toStartWith(`Invalid notification: ${reason}`);
    expect(error + call.error!.message).not.toContain(secret);
  }

  // Both ways leave the field and the rule in the diagnostics, without the content.
  const events = s.rejected();
  expect(events.map(({ data }) => data)).toEqual(
    cases.flatMap(([, reason]) =>
      [{ route: 'POST /v1/messages' }, { tool: 'notify' }].map((source) => ({
        ...source,
        error: expect.stringContaining(reason) as unknown as string,
      })),
    ),
  );
  expect(JSON.stringify(events)).not.toContain(secret);
});

test('a refusal that comes back as a tool result is in the diagnostics too', async () => {
  const s = app();
  const preview = await fetch(new URL('v1/settings/canvas', s.runtime.url), {
    method: 'PUT',
    headers: { origin: new URL(s.runtime.url).origin, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  expect(preview.status).toBe(200);
  const call = await s.tool('decision_put', { key: 'k', answer: secret });
  expect(call.result?.isError).toBe(true);
  expect(call.result?.structuredContent.error).toStartWith('Invalid decision: ');
  expect(s.rejected().map(({ data }) => data)).toEqual([
    { tool: 'decision_put', error: call.result!.structuredContent.error! },
  ]);
  expect(JSON.stringify(s.rejected())).not.toContain(secret);
});

test('a rule that no schema states names its field and is kept too', async () => {
  const s = app();
  const cost = { timeZone: secret };
  const zone = await fetch(new URL('v1/settings/cost-warnings', s.runtime.url), {
    method: 'PUT',
    headers: { origin: new URL(s.runtime.url).origin, 'content-type': 'application/json' },
    body: JSON.stringify(cost),
  });
  expect(zone.status).toBe(400);
  const empty = await s.rest('v1/artifacts', { title: secret });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: 'Give text or file_id' });
  expect(s.rejected().map(({ data }) => data)).toContainEqual({
    route: 'POST /v1/artifacts',
    error: 'Give text or file_id',
  });
  expect(JSON.stringify(s.rejected())).not.toContain(secret);
});

test('a refused query parameter names its rule', async () => {
  const s = app();
  const response = await fetch(new URL('v1/inbox?kind=' + secret, s.runtime.url));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: 'Invalid inbox kind: field kind must be one of: notice, question, result, artifact',
  });
  expect(JSON.stringify(s.rejected())).not.toContain(secret);
});

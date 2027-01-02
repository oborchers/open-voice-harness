/** With the canvas preview on, a call hears what waits, shows it and answers with the same tools. */
import { afterEach, expect, test } from 'bun:test';
import type { Snapshot } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const gpt = `[profile]
prompt="Decision fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
`;

interface Declared {
  name: string;
  description: string;
  parameters: { properties: Record<string, unknown> };
}

test('a call gets what waits, shows it and answers it by voice', async () => {
  const openai = provider();
  const app = start(workspace(gpt), { liveSockets: openai.factory });
  cleanup.push(() => app.close());
  const origin = new URL(app.url).origin;
  const request = (method: string, path: string, body?: unknown) =>
    fetch(new URL(path, app.url), {
      method,
      headers: { origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await request('PUT', '/v1/settings/canvas', { enabled: true });
  const { session } = (await (await request('GET', '/v1/session')).json()) as Snapshot;
  const { decisions } = app.store.workspace;
  const put = (key: string, question: string) =>
    decisions.put(
      session.folder,
      { key, question, options: [{ id: 'yes', label: 'Yes' }] },
      { principal: 'planner', name: 'planner' },
    ).decision.id;
  const first = put('stand', 'Do we book the stand?');
  put('hotel', 'Which hotel?');
  await client(app.url, cleanup);

  const started = openai.requests.filter((frame) => frame['type'] === 'session.start').at(-1) as {
    session: { delegation: { responses: { tools: Declared[] } } };
  };
  const tools = started.session.delegation.responses.tools;
  const tool = (name: string) => tools.find((item) => item.name === name)!;
  expect(tool('status').description).toContain('view decisions');
  expect(Object.keys(tool('answer').parameters.properties)).toContain('option_ids');
  expect(JSON.stringify(openai.requests)).toContain('Do we book the stand?');

  const run = async (id: string, name: string, input: object) => {
    const answer = openai.result(id);
    openai.call(id, name, input as Record<string, string>);
    return (await answer).item.output;
  };
  expect(await run('list', 'status', { view: 'decisions' })).toContain('Do we book the stand?');
  const shown = await request('POST', `/v1/decisions/${first}/shown`, {
    revision: 1,
    visible: true,
  });
  expect(shown.status).toBe(200);
  const sent = await run('yes', 'answer', { id: '1', option_id: 'yes' });
  expect(sent).toContain('answered');
  expect(sent).toContain('Which hotel?');
  expect(decisions.get(session.folder, first).answer).toMatchObject({
    channel: 'voice',
    option_ids: ['yes'],
  });

  // The card of an approval opens after the call asked for it, so a report in time counts.
  const mail = decisions.put(
    session.folder,
    {
      key: 'mail',
      question: 'Send the invitation?',
      options: [
        { id: 'send', label: 'Send it', approves: true },
        { id: 'no', label: 'Do not send' },
      ],
      approval: { action: 'send this mail', text: 'Come by.' },
    },
    { principal: 'planner', name: 'planner' },
  ).decision.id;
  expect(await run('unseen', 'status', { id: mail })).toContain('Read the whole approval aloud');
  const reading = run('seen', 'status', { id: mail });
  await Bun.sleep(200);
  await request('POST', `/v1/decisions/${mail}/shown`, { revision: 1, visible: true });
  expect(await reading).toContain('open on the user');
});

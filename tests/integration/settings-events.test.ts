import { afterEach, expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type { ConversationTextModelSettings } from '@ovh/core/contracts';
import { settingsEvents } from '../../packages/server/src/bootstrap/config-audit';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** A runtime and the settings events another browser of the working folder is told about. */
const profile = `[profile]
secret_store="fixture"
[profile.tools]
enabled=[]
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="secret:VOICE_TOKEN"
`;

function folder() {
  const options = workspace(profile);
  const keys = new Map<string, string>();
  const app = startTestRuntime(options, {
    hasProgram: () => true,
    secrets: {
      registry: new Map([
        [
          'fixture',
          {
            get: (name: string) => Promise.resolve(keys.get(name)),
            set: (name: string, value: string) => Promise.resolve(void keys.set(name, value)),
          },
        ],
      ]),
    },
  });
  cleanup.push(() => app.close());
  const { store } = app;
  const origin = new URL(app.url).origin;
  async function send(method: string, path: string, body?: unknown) {
    const response = await fetch(new URL(path, app.url), {
      method,
      headers: { origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect([path, response.status]).toEqual([path, 200]);
    return response;
  }
  async function told(work: () => unknown): Promise<string[]> {
    const mark = store.watermark();
    await work();
    return store
      .events(mark)
      .map(({ type }) => type)
      .filter((type) => type === 'config.changed');
  }
  /** One event for a write with an effect, none when the same write is repeated. */
  async function once(method: string, path: string, body: unknown) {
    expect([path, body, await told(() => send(method, path, body))]).toEqual([
      path,
      body,
      ['config.changed'],
    ]);
    expect([path, body, await told(() => send(method, path, body))]).toEqual([path, body, []]);
  }
  return { options, app, store, send, told, once };
}

test('every saved setting is announced exactly once', async () => {
  const { once } = folder();
  await once('PUT', '/v1/settings/earcons', { enabled: false });
  await once('PUT', '/v1/settings/call-limits', { maxCallSeconds: 100 });
  // The saved value equals the one in use: only its source changes, which the page shows.
  await once('PUT', '/v1/settings/call-limits', {
    maxCallSeconds: 100,
    safetyCloseAfterSeconds: 600,
  });
  await once('PUT', '/v1/settings/live', { language: 'de-DE' });
  await once('PUT', '/v1/settings/live', { scope: 'global', language: 'fr-FR' });
  await once('PUT', '/v1/settings/approvals', { mode: 'auto' });
  await once('PUT', '/v1/settings/updates', { enabled: false });
  await once('PUT', '/v1/settings/skills', { scope: 'global', skill_sources: ['claude'] });
  await once('PUT', '/v1/settings/capabilities', { tools: { bash: true } });
  await once('PUT', '/v1/settings/mcp/connection', {
    server: 'fixture',
    url: 'http://127.0.0.1:9/mcp',
  });
  await once('PUT', '/v1/settings/mcp/enabled', { server: 'fixture', enabled: false });
});

test('tokens, keys and reloaded rules are announced when they change something', async () => {
  const { options, send, told, app } = folder();
  expect(
    await told(() =>
      send('POST', '/v1/settings/coding-agents', {
        action: 'create',
        sender: 'other-browser',
        submit: false,
      }),
    ),
  ).toEqual(['config.changed']);
  const key = () =>
    fetch(new URL('/settings/secrets', app.url), {
      method: 'POST',
      headers: { origin: new URL(app.url).origin },
      body: new URLSearchParams({ reference: 'live.gpt-live.api_key', value: 'fixture-value' }),
    });
  expect(await told(async () => expect((await key()).status).toBe(200))).toEqual([
    'config.changed',
  ]);
  // Saving the same key again changes nothing a page shows.
  expect(await told(async () => expect((await key()).status).toBe(200))).toEqual([]);
  const reload = () => send('POST', '/v1/settings/instructions');
  expect(await told(reload)).toEqual([]);
  put(`${options.home}/AGENTS.md`, 'Answer briefly.');
  expect(await told(reload)).toEqual(['config.changed']);
});

test('another change during a slow write does not swallow its announcement', async () => {
  const { options, store } = folder();
  const current = () => store.conversations.selected(options.cwd)!;
  const events = settingsEvents(store, current);
  const mark = store.watermark();
  let state = 'before';
  await events.announced(
    'mcp.tools',
    () => state,
    async () => {
      events.changed('updates');
      await Promise.resolve();
      state = 'after';
    },
  );
  expect(store.events(mark).map(({ data }) => data)).toEqual([
    { fields: ['updates'] },
    { fields: ['mcp.tools'] },
  ]);
});

test('a conversation text choice is announced to the other conversations of the folder', async () => {
  const { options, store, send, told } = folder();
  const first = store.conversations.selected(options.cwd)!;
  const other = store.create(options.cwd).id;
  const path = `/v1/conversations/${conversationId(first)}/text-model`;
  const current = (await (await send('GET', path)).json()) as ConversationTextModelSettings;
  const { model } = current;
  expect(model).toBe('gpt-6-luna');
  const mark = store.watermark();
  const save = () => send('PUT', path, { model: model ?? null, reasoningEffort: null });
  // Clearing an unset choice changes nothing.
  expect(await told(() => send('PUT', path, { reasoningEffort: null }))).toEqual([]);
  expect(await told(save)).toEqual(['config.changed']);
  expect(await told(save)).toEqual([]);
  const seen = store.events(mark, 10, other, { folder: options.cwd, conversations: true });
  expect(seen.map(({ type }) => type)).toContain('config.changed');
});

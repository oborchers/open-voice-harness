import { afterEach, expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const native = `
[profile]
prompt="Summary catalog fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="env:SHARED"
[profile.dispatcher]
adapter="openai"
model="gpt-6-luna"
api_key="env:SHARED"
`;

function fixture(extra: string) {
  const options = workspace(native + extra);
  let requests = 0;
  let inference = 0;
  const app = startTestRuntime(options, {
    secrets: {
      registry: new Map([
        [
          'env',
          {
            get: (name) => Promise.resolve(name === 'SHARED' ? 'synthetic-shared' : undefined),
            set: () => Promise.reject(Error('Catalog inspection must not copy credentials')),
          },
        ],
      ]),
    },
    liveModelGet(url) {
      expect(url).toBe('https://api.openai.com/v1/models');
      requests++;
      return Promise.resolve({ data: [{ id: 'gpt-live-1.1' }, { id: 'gpt-6-luna' }] });
    },
    liveSockets: {
      open() {
        inference++;
        throw Error('Catalog inspection must not start voice');
      },
    },
    textModel: {
      turn() {
        inference++;
        throw Error('Catalog inspection must not run a text model');
      },
    },
    summaryTransport: {
      send() {
        inference++;
        throw Error('Catalog inspection must not run a summary');
      },
    },
  });
  cleanup.push(() => app.close());
  return {
    get requests() {
      return requests;
    },
    get inference() {
      return inference;
    },
    async read(query = '', input?: LiveSettingsInput) {
      const response = await fetch(new URL('/v1/settings/live' + query, app.url), {
        method: input ? 'PUT' : 'GET',
        headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
        ...(input ? { body: JSON.stringify(input) } : {}),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as LiveSettings;
    },
  };
}

for (const separate of [false, true])
  test(`summary catalog follows the effective ${separate ? 'explicitly changed' : 'inferred'} source while sharing its credential cache`, async () => {
    const f = fixture(
      separate ? '\n[profile.summary]\nadapter="responses"\napi_key="env:ABSENT"\n' : '',
    );
    const unchecked = await f.read('?catalog=false');
    expect(unchecked.modelRoles?.summary?.catalog).toBe('unchecked');
    expect(f.requests).toBe(0);
    const initial = await f.read();
    expect(initial.modelRoles?.dispatcher?.catalog).toBe('ready');
    expect(initial.modelRoles?.summary?.catalog).toBe(separate ? 'unchecked' : 'ready');
    expect(f.requests).toBe(1);
    if (separate) {
      expect(initial.modelRoles?.summaryEnablement?.available).toBe(false);
      const switched = await f.read('', {
        modelRoles: { summary: { credentialSource: 'voice' }, summaries: false },
      });
      expect(switched.modelRoles?.summaryEnablement).toMatchObject({
        credentialSource: 'voice',
        available: true,
        enabled: false,
      });
      expect(switched.modelRoles?.summary?.catalog).toBe('ready');
    }
    const ready = await f.read();
    expect(ready.modelRoles?.summary?.catalog).toBe('ready');
    expect(
      ready.modelRoles?.summary?.choices.some(
        (choice) => choice.model === 'gpt-6-luna' && choice.available,
      ),
    ).toBe(true);
    expect((await f.read('?catalog=false')).modelRoles?.summary?.catalog).toBe('ready');
    expect(f.requests).toBe(1);
    expect((await f.read('?refresh=true')).modelRoles?.summary?.catalog).toBe('ready');
    expect(f.requests).toBe(2);
    expect(f.inference).toBe(0);
  });

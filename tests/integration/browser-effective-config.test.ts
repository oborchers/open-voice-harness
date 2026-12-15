import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserEffectiveConfig, ConversationSelection } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { earconWav } from '../fixtures/earcons';
import { startTestRuntime as start } from '../fixtures/runtime';

test('browser configuration reflects the next call and publishes only values and source categories', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-config-'));
  const profile = join(home, 'profiles', 'default');
  const soundPath = join(home, 'local-sound.wav');
  const keyName = 'OVH_BROWSER_CONFIG_TEST_KEY';
  const keyValue = 'fixture-browser-config-value';
  const previous = process.env[keyName];
  let runtime: ReturnType<typeof start> | undefined;
  try {
    process.env[keyName] = keyValue;
    mkdirSync(profile, { recursive: true });
    writeFileSync(soundPath, earconWav());
    writeFileSync(
      join(profile, 'profile.toml'),
      `config_version=1
[profile.earcon_assets]
ready=${JSON.stringify(soundPath)}
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="private-responses-model"
maxSessionSeconds=120
maxCostUsd=0
[profile.live.adapters.gpt-live.secrets]
api_key="env:${keyName}"
`,
    );
    writeFileSync(
      join(profile, 'unlock.toml'),
      'config_version=1\n[profile.tools]\nenabled=["read"]\n',
    );
    const options = { home, cwd: home, port: 0 };
    const agent = createToken(options, 'browser-config-agent');
    runtime = start(options, { liveModelGet: () => Promise.reject(new Error('Offline fixture')) });
    const base = runtime.url;
    const endpoint = new URL('/v1/settings/effective', base);
    const get = async (): Promise<BrowserEffectiveConfig> => {
      const response = await fetch(endpoint);
      expect(response.status).toBe(200);
      const text = await response.text();
      for (const hidden of [
        home,
        soundPath,
        keyName,
        keyValue,
        'responsesModel',
        'responsesEffort',
      ])
        expect(text).not.toContain(hidden);
      return JSON.parse(text) as BrowserEffectiveConfig;
    };
    const select = async (idempotencyKey: string) => {
      const response = await fetch(new URL('/v1/conversations', base), {
        method: 'POST',
        headers: { Origin: new URL(base).origin, 'Idempotency-Key': idempotencyKey },
      });
      expect(response.ok).toBe(true);
      return (await response.json()) as ConversationSelection;
    };

    const initial = await get();
    expect(initial.voice).toEqual({
      provider: { label: 'Provider', value: 'OpenAI GPT-Live', source: 'profile' },
      model: { label: 'Model', value: 'gpt-live-1.1', source: 'profile' },
      transport: { label: 'Transport', value: 'WebRTC', source: 'defaults' },
    });
    const rows = initial.sections.flatMap(({ settings }) => settings);
    expect(rows).toContainEqual({
      label: 'Reasoning model',
      value: 'private-responses-model',
      source: 'profile',
    });
    expect(rows).toContainEqual({
      label: 'Reasoning effort',
      value: 'Provider default',
      source: 'defaults',
    });
    expect(rows.some(({ label }) => label === 'Model')).toBe(false);
    expect(rows).toContainEqual({
      label: 'Provider key source',
      value: 'Environment',
      source: 'environment',
    });
    expect(rows).toContainEqual({
      label: 'Ready to speak',
      value: 'Configured audio file',
      source: 'profile',
    });
    expect(rows).toContainEqual({ label: 'Explicit tool allowlist', value: 1, source: 'unlock' });
    expect(rows).toContainEqual({ label: 'Voice time budget', value: '2 min', source: 'profile' });
    expect(rows).toContainEqual({
      label: 'Live cost limit',
      value: 'Unlimited',
      source: 'profile',
    });
    expect((await select('first-config-call')).audio.transport).toBe('webrtc');

    const updated = await fetch(new URL('/v1/settings/live', base), {
      method: 'PUT',
      headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapters: {
          'gpt-live': {
            configVersion: 1,
            values: {
              transport: 'websocket',
              responsesModel: 'gpt-6-luna',
              responsesEffort: 'high',
            },
          },
        },
      }),
    });
    expect(updated.status).toBe(200);
    const effective = await get();
    expect(effective.voice.transport).toEqual({
      label: 'Transport',
      value: 'WebSocket',
      source: 'browser-settings',
    });
    const effectiveRows = effective.sections.flatMap(({ settings }) => settings);
    expect(effectiveRows).toContainEqual({
      label: 'Reasoning model',
      value: 'GPT-6 Luna',
      source: 'browser-settings',
    });
    expect(effectiveRows).toContainEqual({
      label: 'Reasoning effort',
      value: 'High',
      source: 'browser-settings',
    });
    const defaultEffort = await fetch(new URL('/v1/settings/live?catalog=false', base), {
      method: 'PUT',
      headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapters: {
          'gpt-live': {
            configVersion: 1,
            values: {
              transport: 'websocket',
              responsesEffort: 'provider-default',
              responsesModel: 'gpt-6-luna',
            },
          },
        },
      }),
    });
    expect(defaultEffort.status).toBe(200);
    expect((await get()).sections.flatMap(({ settings }) => settings)).toContainEqual({
      label: 'Reasoning effort',
      value: 'Medium (provider default)',
      source: 'browser-settings',
    });
    expect((await select('second-config-call')).audio.transport).toBe('websocket');
    expect((await fetch(endpoint, { headers: { Authorization: `Bearer ${agent}` } })).status).toBe(
      403,
    );
    expect((await fetch(endpoint, { method: 'PUT' })).status).toBe(404);
  } finally {
    if (previous === undefined) delete process.env[keyName];
    else process.env[keyName] = previous;
    runtime?.close();
    rmSync(home, { recursive: true, force: true });
  }
});

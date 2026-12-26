import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveSettings } from '@ovh/core/contracts';
import { trust } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { client, geminiPeer } from './live-tool-helper';
import { cleanup, put, workspace } from './mcp-helpers';

test('a shared language reaches both folders, and a trusted override resets to the shared value', async () => {
  const options = workspace('[profile]\nprompt="Fixture"\n[profile.live]\nadapter="gemini-live"\n');
  const second = join(options.root, 'second');
  mkdirSync(second);
  const local: (() => void)[] = [];

  async function visit(
    cwd: string,
    work: (url: string, peer: ReturnType<typeof geminiPeer>) => Promise<void>,
  ) {
    const peer = geminiPeer();
    const runtime = startTestRuntime(
      { ...options, cwd },
      {
        liveSockets: peer.factory,
        liveModelGet: () => Promise.reject(new Error('Offline fixture')),
      },
    );
    try {
      await work(runtime.url, peer);
    } finally {
      for (const close of local.splice(0)) close();
      runtime.close();
    }
  }

  async function settings(url: string, value?: object, status = 200) {
    const endpoint = new URL('/v1/settings/live?catalog=false', url);
    const response = await fetch(
      endpoint,
      value && {
        method: 'PUT',
        body: JSON.stringify(value),
        headers: { Origin: endpoint.origin, 'Content-Type': 'application/json' },
      },
    );
    expect(response.status).toBe(status);
    return (await response.json()) as LiveSettings;
  }

  async function speech(url: string, peer: ReturnType<typeof geminiPeer>) {
    await client(url, local);
    const body = peer.frames[0]?.setup as { generation_config?: { speech_config?: unknown } };
    return body.generation_config?.speech_config;
  }

  // German has a fixed voice, which an unreadable list leaves in place.
  const german = [{ voice: 'de-de-assistant-5', language: 'de-DE' }];
  try {
    await visit(options.cwd, async (url, peer) => {
      expect(await speech(url, peer)).toBeUndefined();
      await settings(url, { scope: 'device', language: 'de-DE' }, 400);
      await settings(url, { scope: 'global' }, 400);
      await settings(url, { scope: 'global', language: 'de-DE', adapter: 'gpt-live' }, 400);
      await settings(url, { scope: 'global', language: 'de-DE' });
    });
    put(join(second, '.ovh/config.toml'), 'config_version=1\n[profile]\nlanguage="it-IT"\n');
    await visit(second, async (url, peer) => {
      expect((await settings(url)).language).toMatchObject({
        value: 'de-DE',
        origin: 'global-settings',
      });
      await settings(url, { scope: 'project', language: 'fr-FR' }, 400);
      expect(await speech(url, peer)).toEqual(german);
    });
    trust({ ...options, cwd: second });
    await visit(second, async (url) => {
      expect((await settings(url)).language).toMatchObject({
        value: 'it-IT',
        origin: 'project',
        preferences: { global: 'de-DE', project: null },
      });
      await settings(url, { scope: 'project', language: 'fr-FR' });
      const reset = await settings(url, { scope: 'project', language: null });
      expect(reset.language).toMatchObject({ value: 'it-IT', origin: 'project' });
      await settings(url, { scope: 'project', language: 'fr-FR' });
    });
    put(join(second, '.ovh/config.toml'), 'config_version=1\n');
    await visit(second, async (url, peer) => {
      expect((await settings(url)).language).toMatchObject({
        value: 'fr-FR',
        origin: 'project-settings',
      });
      expect(await speech(url, peer)).toEqual([{ language: 'fr-FR' }]);
      const reset = await settings(url, { scope: 'project', language: null });
      expect(reset.language).toMatchObject({ value: 'de-DE', origin: 'global-settings' });
    });
    await visit(options.cwd, async (url, peer) => {
      expect((await settings(url)).language).toMatchObject({
        value: 'de-DE',
        origin: 'global-settings',
      });
      expect(await speech(url, peer)).toEqual(german);
      await settings(url, { scope: 'global', language: null });
    });
    await visit(second, async (url, peer) => {
      const language = (await settings(url)).language;
      expect(language).toMatchObject({ origin: 'defaults' });
      expect(language?.value).toBeUndefined();
      expect(await speech(url, peer)).toBeUndefined();
    });
  } finally {
    for (const close of cleanup.splice(0).reverse()) close();
  }
}, 15000);

test('a call replaces a library voice that Google no longer lists and says so', async () => {
  const options = workspace(
    '[profile]\nprompt="Fixture"\nlanguage="de-DE"\n[profile.live]\nadapter="gemini-live"\n[profile.live.adapters.gemini-live]\nvoice="de-de-gone-1"\n',
  );
  const peer = geminiPeer();
  const local: (() => void)[] = [];
  const listed = { id: 'de-de-assistant-5', language_code: 'de-DE' };
  let reads = 0;
  const runtime = startTestRuntime(options, {
    liveSockets: peer.factory,
    liveModelGet: (url) => {
      if (!url.includes('/voices')) return Promise.resolve({});
      reads++;
      return Promise.resolve({ voices: [listed] });
    },
  });
  try {
    // The settings page reads the list that the calls of this server then use.
    const url = new URL('/v1/settings/voices?adapter=gemini-live&language=de-DE', runtime.url);
    expect((await fetch(url)).status).toBe(200);
    const read = reads;
    const { received } = await client(runtime.url, local);
    const setup = peer.frames[0]?.setup as { generation_config?: { speech_config?: unknown } };
    expect(setup.generation_config?.speech_config).toEqual([
      { voice: 'de-de-assistant-5', language: 'de-DE' },
    ]);
    const notice = () => received.find(({ reason }) => reason === 'voice_replaced');
    for (let tries = 0; !notice() && tries < 200; tries++) await Bun.sleep(5);
    expect(notice()?.['message']).toBe(
      'Die Stimme de-de-gone-1 gibt es nicht mehr. Dieser Anruf nutzt de-de-assistant-5. Eine andere wählst du in den Einstellungen.',
    );
    expect(reads).toBe(read);
  } finally {
    for (const close of local) close();
    runtime.close();
    for (const close of cleanup.splice(0).reverse()) close();
  }
}, 15000);

test('a call with a fixed voice starts although Google never answers with its list', async () => {
  const options = workspace(
    '[profile]\nprompt="Fixture"\nlanguage="de-DE"\n[profile.live]\nadapter="gemini-live"\n',
  );
  const peer = geminiPeer();
  const local: (() => void)[] = [];
  const runtime = startTestRuntime(options, {
    liveSockets: peer.factory,
    liveModelGet: () => new Promise(() => {}),
  });
  try {
    const started = performance.now();
    await client(runtime.url, local);
    // The call would wait 1.5 s if it depended on the list.
    expect(performance.now() - started).toBeLessThan(1200);
    const setup = peer.frames[0]?.setup as { generation_config?: { speech_config?: unknown } };
    expect(setup.generation_config?.speech_config).toEqual([
      { voice: 'de-de-assistant-5', language: 'de-DE' },
    ]);
  } finally {
    for (const close of local) close();
    runtime.close();
    for (const close of cleanup.splice(0).reverse()) close();
  }
}, 15000);

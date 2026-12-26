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

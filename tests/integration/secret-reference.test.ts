import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';

test('a profile starts with a secret reference without exposing a value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-secret-acceptance-'));
  writeFileSync(
    join(root, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="env"\n[profile.live.adapters.gpt-live]\n[profile.live.adapters.gpt-live.secrets]\napi_key = "secret:VOICE_TOKEN"\n',
  );
  let runtime: ReturnType<typeof start> | undefined;
  let failure: unknown;
  try {
    try {
      runtime = start({ cwd: root, home: root, port: 0 });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeUndefined();
    const response = await fetch(runtime!.url + 'v1/config/effective');
    expect(await response.text()).not.toContain('VOICE_TOKEN');
  } finally {
    runtime?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';

test('a profile starts with a secret reference without exposing a value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-secret-acceptance-'));
  writeFileSync(
    join(root, 'config.toml'),
    'config_version=1\n[profile]\napi_key="secret:VOICE_TOKEN"\nsecret_store="env"\n',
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
    const config = (await response.json()) as { values: { profile: { api_key: string } } };
    expect(config.values.profile.api_key).toBe('secret:VOICE_TOKEN');
  } finally {
    runtime?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration } from '../../packages/server/src/bootstrap/configuration';

test('reading the configuration writes no file, also with an old tool name saved', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-configuration-read-'));
  const home = join(root, 'home');
  const cwd = join(root, 'work');
  mkdirSync(join(home, 'profiles/default'), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const unlock = join(home, 'profiles/default/unlock.toml');
  const saved = 'config_version=1\n[profile.tools]\nenabled=["read","inbox_read"]\n';
  writeFileSync(unlock, saved);
  try {
    expect(configuration({ cwd, home }).config.values.profile.tools?.enabled).toEqual([
      'read',
      'inbox_read',
    ]);
    expect(readFileSync(unlock, 'utf8')).toBe(saved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

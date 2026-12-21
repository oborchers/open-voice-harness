import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration } from '../../packages/server/src/bootstrap/configuration';
import { renameSavedTools } from '../../packages/server/src/bootstrap/saved-tools';

test('a saved tool list gets the two new tools once and keeps every other entry', () => {
  const saved = {
    config_version: 1 as const,
    profile: {
      live: {},
      tools: {
        enabled: [
          'read',
          'request_answer',
          'agent_status',
          'agent_result',
          'inbox_answer',
          'mcp_result',
          'bash',
        ],
      },
    },
  };
  expect(renameSavedTools(saved)?.profile?.tools?.enabled).toEqual([
    'read',
    'answer',
    'status',
    'bash',
  ]);
  expect(saved.profile.tools.enabled).toHaveLength(7);
});

test('a layer without an old name stays as it is', () => {
  expect(
    renameSavedTools({
      config_version: 1,
      profile: { live: {}, tools: { enabled: ['answer', 'status'] } },
    }),
  ).toBeUndefined();
  expect(renameSavedTools({ config_version: 1 })).toBeUndefined();
});

test('the first start rewrites the saved unlock layer and leaves profile.toml alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-saved-tools-'));
  const home = join(root, 'home');
  const cwd = join(root, 'work');
  mkdirSync(join(home, 'profiles/default'), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const profile = 'config_version=1\n[profile.tools]\nenabled=["request_answer"]\n';
  writeFileSync(join(home, 'profiles/default/profile.toml'), profile);
  writeFileSync(
    join(home, 'profiles/default/unlock.toml'),
    'config_version=1\n[profile.tools]\nenabled=["read","inbox_read","ask_answer"]\n',
  );
  const loaded = configuration({ cwd, home });
  expect(loaded.config.values.profile.tools?.enabled).toEqual(['read', 'status', 'answer']);
  expect(readFileSync(join(home, 'profiles/default/unlock.toml'), 'utf8')).toContain(
    '"read", "status", "answer"',
  );
  expect(readFileSync(join(home, 'profiles/default/profile.toml'), 'utf8')).toBe(profile);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkSizeRatchet } from './size-ratchet';

interface SizeFixture {
  name: string;
  lines: number;
  fails: boolean;
  suppress?: boolean;
  shebang?: boolean;
}

export async function sizeRatchetFixtures(): Promise<number> {
  const cases = (await Bun.file(
    new URL('../tests/fixtures/size-ratchet/cases.json', import.meta.url),
  ).json()) as SizeFixture[];
  const env = {
    PATH: process.env['PATH'],
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const source = (lines: number) => 'export {};\n'.repeat(lines);
  for (const fixture of cases) {
    const cwd = mkdtempSync(join(tmpdir(), 'ovh-size-ratchet-'));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd, env, stdout: 'pipe', stderr: 'pipe' });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    try {
      git('init', '--template=', '-b', 'topic');
      mkdirSync(join(cwd, 'apps/web'), { recursive: true });
      writeFileSync(
        join(cwd, 'apps/web/file.ts'),
        (fixture.suppress ? '/* eslint-disable max-lines */\n' : '') +
          (fixture.shebang ? '#!/usr/bin/env bun\n' : '') +
          source(fixture.lines),
      );
      let error = '';
      try {
        await checkSizeRatchet(env, cwd);
      } catch (issue) {
        error = issue instanceof Error ? issue.message : String(issue);
      }
      const marker = 'Production file growth rejected';
      if (fixture.fails ? !error.includes(marker) : error !== '')
        throw new Error(`Size fixture ${fixture.name}: ${error || 'unexpected acceptance'}`);
      if (fixture.suppress) {
        // Both actual quality modes must stop at the guard, before invoking other tools.
        for (const mode of ['fast', 'full']) {
          const result = Bun.spawnSync(
            ['bun', resolve(import.meta.dir, '../tests/fixtures/size-ratchet/quality.ts'), mode],
            { cwd, env, stdout: 'pipe', stderr: 'pipe' },
          );
          if (result.exitCode === 0 || !result.stderr.toString().includes(marker))
            throw new Error(
              `${mode} quality path did not reject size fixture: ${result.stderr.toString()}`,
            );
        }
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
  return cases.length + 2;
}

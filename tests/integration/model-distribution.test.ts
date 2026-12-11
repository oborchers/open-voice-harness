import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('native model adapters survive deferred import outside checkout without Bun on PATH or global network', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ovh-model-native-'));
  try {
    const executable = join(directory, 'model-probe');
    const build = Bun.spawn(
      [
        process.execPath,
        'build',
        '--compile',
        resolve('tests/fixtures/model-native.ts'),
        '--outfile',
        executable,
      ],
      { cwd: directory, stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, errors] = await Promise.all([build.exited, new Response(build.stderr).text()]);
    expect(errors).not.toContain('error:');
    expect(code).toBe(0);
    const path = join(directory, 'empty-path');
    mkdirSync(path);
    const child = Bun.spawn([executable], {
      cwd: directory,
      env: { PATH: path },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [status, output, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(output).toContain('Three standalone model adapters passed');
    console.log(`Native model probe: ${statSync(executable).size} bytes`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

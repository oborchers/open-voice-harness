import { expect, test } from 'bun:test';

test('composer input works when a non-React DOM suite runs first', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      'test',
      '--preload',
      './tests/coverage.preload.ts',
      '--preload',
      './tests/unit/preload.ts',
      'tests/unit/call-scroll.test.ts',
      'tests/unit/web-composer.test.tsx',
    ],
    {
      env: { ...process.env, OVH_COVERAGE_FILE: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  try {
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const output = stdout + stderr;
    // Keep the regression sensitive to teardown before the first React mount.
    const scroll = output.indexOf('tests/unit/call-scroll.test.ts:');
    const composer = output.indexOf('tests/unit/web-composer.test.tsx:');
    expect(scroll).toBeGreaterThanOrEqual(0);
    expect(composer).toBeGreaterThan(scroll);
    if (status !== 0) throw new Error(output);
    expect(output).toContain('(pass) Enter sends typed text');
    expect(output).toContain('(pass) sending into an older conversation');
    expect(output).toContain('0 fail');
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
}, 15000);

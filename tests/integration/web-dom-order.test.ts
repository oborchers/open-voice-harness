import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('composer input works after a previous DOM has been torn down', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ovh-web-dom-order-'));
  const report = join(directory, 'results.xml');
  const env: NodeJS.ProcessEnv = { ...process.env, OVH_COVERAGE_FILE: '' };
  delete env['AI_AGENT'];
  delete env['CLAUDECODE'];
  const files = ['tests/unit/web-composer.test.tsx'];
  const child = Bun.spawn(
    [
      process.execPath,
      'test',
      '--preload',
      './tests/coverage.preload.ts',
      '--preload',
      './tests/unit/preload.ts',
      '--preload',
      './tests/fixtures/web-dom-teardown.ts',
      '--reporter=junit',
      `--reporter-outfile=${report}`,
      ...files,
    ],
    {
      env,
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
    if (status !== 0) throw new Error(stdout + stderr);
    // Parse the machine report, independent of Bun's agent/terminal output mode.
    const suites = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          `import json, sys, xml.etree.ElementTree as ET
print(json.dumps([suite.attrib for suite in ET.parse(sys.argv[1]).iter('testsuite')]))`,
          report,
        ],
        { encoding: 'utf8' },
      ),
    ) as { file: string; tests: string; failures: string; skipped: string }[];
    expect(suites.map((suite) => suite.file)).toEqual(files);
    for (const suite of suites) {
      expect(Number(suite.tests)).toBeGreaterThan(0);
      expect(suite.failures).toBe('0');
      expect(suite.skipped).toBe('0');
    }
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
    rmSync(directory, { recursive: true, force: true });
  }
  // The child runs a whole instrumented test file: about 11 seconds on a Mac, more on a CI runner.
}, 60000);

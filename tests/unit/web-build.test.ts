import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertWebBuild,
  installAssets,
  webFileVersion,
  webSourceVersion,
} from '../../packages/server/src/platform/web-build';

test('startup stamp rejects missing metadata, obsolete client fixture and source edits', () => {
  const source = mkdtempSync(join(tmpdir(), 'ovh-web-stamp-'));
  const directory = join(source, 'dist/web');
  try {
    for (const dir of [
      'dist/web/icons',
      'apps/web',
      'schemas',
      'scripts',
      'packages/core/src/contracts',
    ])
      mkdirSync(join(source, dir), { recursive: true });
    for (const name of ['client.js', 'client.css', 'worklet.js', 'index.html', ...installAssets])
      writeFileSync(join(directory, name), 'current');
    for (const name of [
      'apps/web/client.ts',
      'schemas/runtime.json',
      'bun.lock',
      'scripts/web-build.ts',
    ])
      writeFileSync(join(source, name), 'source');
    const location = { source, directory };
    expect(() => assertWebBuild(location)).toThrow('Web-Build veraltet, bun run build');
    const stamp = () =>
      writeFileSync(
        join(directory, 'meta.json'),
        JSON.stringify({
          sourceVersion: webSourceVersion(source),
          fileVersion: webFileVersion(directory),
        }),
      );
    stamp();
    expect(() => assertWebBuild(location)).not.toThrow();
    copyFileSync('tests/fixtures/stale-client.js', join(directory, 'client.js'));
    expect(() => assertWebBuild(location)).toThrow('Web-Build veraltet');
    stamp();
    writeFileSync(join(source, 'apps/web/client.ts'), 'edited');
    expect(() => assertWebBuild(location)).toThrow('Web-Build veraltet');
    stamp();
    expect(() => assertWebBuild(location)).not.toThrow();
    expect(() => assertWebBuild({ directory })).toThrow('Web-Build veraltet');
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

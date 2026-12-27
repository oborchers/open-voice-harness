/** What a call runs is in the checksum of the recorded results, or is left out for a reason. */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { checksumFiles } from '../../scripts/release-checksum';

const root = join(import.meta.dir, '../..');
const watched = /^(?:packages\/server\/src\/ingress|apps\/web\/platform)\//;

/** Reached from a call, and no recorded result depends on them. */
const leftOut = {
  'sounds that the page plays by itself, none reaches the model': [
    'apps/web/platform/audio-clock.ts',
    'apps/web/platform/earcons.ts',
    'packages/server/src/ingress/work-signal.ts',
  ],
  'only records what happened': [
    'apps/web/platform/browser-diagnostics.ts',
    'apps/web/platform/diagnostic-ports.ts',
    'apps/web/platform/hearing-capture.ts',
    'apps/web/platform/media-log.ts',
    'packages/server/src/ingress/hearing-capture.ts',
  ],
  'the HTTP client of the app, of which a call uses the error type': [
    'apps/web/platform/api-conversations.ts',
    'apps/web/platform/api-http.ts',
    'apps/web/platform/api-settings.ts',
    'apps/web/platform/api.ts',
    'apps/web/platform/history-read.ts',
    'apps/web/platform/inbox-api.ts',
  ],
  'addresses of pages and shipped files': [
    'apps/web/platform/assets.ts',
    'apps/web/platform/paths.ts',
  ],
  'settings routes, agent jobs and the MCP protocol of other clients': [
    'packages/server/src/ingress/capabilities.ts',
    'packages/server/src/ingress/mcp-jobs.ts',
    'packages/server/src/ingress/mcp-task.ts',
    'packages/server/src/ingress/request-json.ts',
  ],
  'writes summaries with a text model, which has its own probe': [
    'packages/server/src/ingress/conversation-summary.ts',
  ],
};

const transpiler = new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true });
/** The relative imports that remain at run time, so none that only names a type. */
const imports = (source: string) =>
  transpiler
    .scanImports(source)
    .map(({ path }) => path)
    .filter((path) => path.startsWith('.'));

const matches = (pattern: string) =>
  [...new Bun.Glob(pattern).scanSync({ cwd: root })].map((path) => path.replaceAll('\\', '/'));

function reached(from: string[]): Set<string> {
  const files = new Set(from);
  // A set also visits what is added while it is walked.
  for (const file of files) {
    if (!/\.[jt]sx?$/.test(file)) continue;
    const folder = join(root, dirname(file));
    for (const path of imports(readFileSync(join(root, file), 'utf8')))
      files.add(relative(root, Bun.resolveSync(path, folder)).replaceAll('\\', '/'));
  }
  return files;
}

test('an import that only names a type does not count', () => {
  const source = `import type { A } from './a';
    import { B } from './b';
    import { c } from './c';
    export type { D } from './d';
    export { e } from './e';
    export const f: B = c(() => import('./g'));`;
  expect(imports(source)).toEqual(['./c', './e', './g']);
});

test('every server ingress and web platform file that a call runs is listed or left out', () => {
  const listed = new Set(Object.values(checksumFiles).flat().flatMap(matches));
  const run = reached([...checksumFiles.call, ...checksumFiles.connection].flatMap(matches));
  const unlisted = [...run].filter((file) => watched.test(file) && !listed.has(file));
  // A new file goes into scripts/release-checksum.ts if it can change what happens in a call.
  expect(unlisted.sort()).toEqual(Object.values(leftOut).flat().sort());
});

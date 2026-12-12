import { afterAll } from 'bun:test';
import { createInstrumenter } from 'istanbul-lib-instrument';
import type { CoverageMapData } from 'istanbul-lib-coverage';

declare global {
  var __coverage__: CoverageMapData | undefined;
}
Bun.plugin({
  name: 'branch-coverage',
  setup(build) {
    build.onLoad({ filter: /\/(packages\/.*\/src|apps\/(cli|web))\/.*\.tsx?$/ }, async (args) => {
      const loader = args.path.endsWith('.tsx') ? 'tsx' : 'ts';
      if (/\/(generated|contracts)\//.test(args.path))
        return { contents: await Bun.file(args.path).text(), loader };
      const instrumenter = createInstrumenter({
        esModules: true,
        parserPlugins: loader === 'tsx' ? ['typescript', 'jsx'] : ['typescript'],
      });
      const code = instrumenter.instrumentSync(await Bun.file(args.path).text(), args.path);
      return { contents: code, loader };
    });
  },
});
afterAll(async () => {
  const target = process.env['OVH_COVERAGE_FILE'];
  if (target) await Bun.write(target, JSON.stringify(globalThis.__coverage__ ?? {}));
});

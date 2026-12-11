import { afterAll } from 'bun:test';
import { createInstrumenter } from 'istanbul-lib-instrument';
import type { CoverageMapData } from 'istanbul-lib-coverage';

declare global {
  var __coverage__: CoverageMapData | undefined;
}
Bun.plugin({
  name: 'branch-coverage',
  setup(build) {
    build.onLoad({ filter: /\/(packages\/.*\/src|apps\/(cli|web))\/.*\.ts$/ }, async (args) => {
      if (/\/(generated|contracts)\//.test(args.path))
        return { contents: await Bun.file(args.path).text(), loader: 'ts' };
      const instrumenter = createInstrumenter({ esModules: true, parserPlugins: ['typescript'] });
      const code = instrumenter.instrumentSync(await Bun.file(args.path).text(), args.path);
      return { contents: code, loader: 'ts' };
    });
  },
});
afterAll(async () => {
  const target = process.env['OVH_COVERAGE_FILE'];
  if (target) await Bun.write(target, JSON.stringify(globalThis.__coverage__ ?? {}));
});

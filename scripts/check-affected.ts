import ts from 'typescript';
import { relative, resolve } from 'node:path';
import { withoutGitEnvironment } from './environment';
import { checkBase } from './check-base';

export function affectedTests(
  changed: string[],
  graph: Map<string, string[]>,
  tests: string[],
): string[] {
  const affected = new Set(changed);
  let previous = -1;
  while (previous !== affected.size) {
    previous = affected.size;
    for (const [path, imports] of graph)
      if (imports.some((dependency) => affected.has(dependency))) affected.add(path);
  }
  return tests.filter((path) => affected.has(path)).sort();
}

export async function changedTests(): Promise<string[]> {
  const base = await checkBase();
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], {
      env: withoutGitEnvironment(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode) throw new Error(result.stderr.toString());
    return result.stdout.toString().split('\0').filter(Boolean);
  };
  const changed = [
    ...git('diff', '--name-only', '-z', base),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
  const tests = ['integration', 'browser'].flatMap((kind) => [
    ...new Bun.Glob(`tests/${kind}/**/*.test.ts`).scanSync('.'),
  ]);
  // These inputs affect runtime behavior without a TypeScript import edge.
  if (
    changed.some((path) =>
      /^(schemas\/|patches\/|package.json$|bun.lock$|tsconfig|scripts\/(web-build|distribution)\.ts$)/.test(
        path,
      ),
    )
  )
    return tests.sort();
  const graph = new Map<string, string[]>();
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
  const cache = ts.createModuleResolutionCache(process.cwd(), (path) => path, options);
  for (const root of ['packages', 'apps', 'tests', 'scripts']) {
    for (const path of new Bun.Glob(`${root}/**/*.{ts,tsx}`).scanSync('.')) {
      if (path.includes('/node_modules/') || path.startsWith('tests/fixtures/')) continue;
      const source = await Bun.file(path).text();
      const imports = ts
        .preProcessFile(source, true, true)
        .importedFiles.flatMap(({ fileName }) => {
          const module = ts.resolveModuleName(
            fileName,
            resolve(path),
            options,
            ts.sys,
            cache,
          ).resolvedModule;
          return module
            ? [
                relative(
                  process.cwd(),
                  ts.sys.realpath?.(module.resolvedFileName) ?? module.resolvedFileName,
                ),
              ]
            : [];
        });
      // Executable and fixture paths passed as strings also establish dependencies.
      imports.push(...changed.filter((dependency) => source.includes(dependency)));
      graph.set(path, imports);
    }
  }
  // Browser tests consume the built client rather than importing its source.
  if (changed.some((path) => path.startsWith('apps/web/')))
    for (const path of tests.filter((path) => path.startsWith('tests/browser/')))
      graph.set(path, [...(graph.get(path) ?? []), ...changed]);
  return affectedTests(changed, graph, tests);
}

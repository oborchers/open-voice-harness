import ts from 'typescript';
import { relative, resolve } from 'node:path';
import { withoutGitEnvironment } from './environment';
import { checkBase } from './check-base';

export function affectedTests(
  changed: string[],
  graph: Map<string, string[]>,
  tests: string[],
  sources = new Map<string, string>(),
): string[] {
  const paths = [...new Set([...graph.keys(), ...changed])];
  const dependencies = new Map(graph);
  for (const [path, source] of sources)
    dependencies.set(path, [...(graph.get(path) ?? []), ...sourceReferences(source, paths)]);
  const affected = new Set(changed);
  let previous = -1;
  while (previous !== affected.size) {
    previous = affected.size;
    for (const [path, imports] of dependencies)
      if (imports.some((dependency) => affected.has(dependency))) affected.add(path);
  }
  return tests.filter((path) => affected.has(path)).sort();
}

export function runtimeManifest(source: string): string {
  const manifest = JSON.parse(source) as { scripts?: Record<string, string> };
  if (manifest.scripts)
    for (const key of Object.keys(manifest.scripts))
      if (key === 'check' || key.startsWith('check:')) delete manifest.scripts[key];
  return JSON.stringify(manifest);
}

export function sourceReferences(source: string, changed: string[]): string[] {
  // A workspace file named AGENTS.md is not this checkout's contributor guide.
  return changed.filter(
    (path) => /^(scripts|tests|schemas|apps|packages)\//.test(path) && source.includes(path),
  );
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
  let changed = [
    ...git('diff', '--name-only', '-z', base),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
  if (changed.includes('package.json')) {
    const baseline = Bun.spawnSync(['git', 'show', `${base}:package.json`], {
      env: withoutGitEnvironment(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (baseline.exitCode) throw new Error(baseline.stderr.toString());
    if (
      runtimeManifest(baseline.stdout.toString()) ===
      runtimeManifest(await Bun.file('package.json').text())
    )
      changed = changed.filter((path) => path !== 'package.json');
  }
  const tests = ['integration', 'browser'].flatMap((kind) => [
    ...new Bun.Glob(`tests/${kind}/**/*.test.ts`).scanSync('.'),
  ]);
  // These inputs affect runtime behavior without a TypeScript import edge.
  if (
    changed.some((path) =>
      /^(schemas\/|patches\/|(?:packages|apps)\/[^/]+\/package.json$|package.json$|bun.lock$|tsconfig|scripts\/(web-build|distribution)\.ts$)/.test(
        path,
      ),
    )
  )
    return tests.sort();
  const graph = new Map<string, string[]>();
  const sources = new Map<string, string>();
  const config = ts.readConfigFile('tsconfig.json', (path) => ts.sys.readFile(path));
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
      sources.set(path, source);
      graph.set(path, imports);
    }
  }
  // Browser tests consume the built client rather than importing its source.
  if (changed.some((path) => path.startsWith('apps/web/')))
    for (const path of tests.filter((path) => path.startsWith('tests/browser/')))
      graph.set(path, [...(graph.get(path) ?? []), ...changed]);
  return affectedTests(changed, graph, tests, sources);
}

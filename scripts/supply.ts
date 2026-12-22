import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

interface Manifest {
  name: string;
  version: string;
  license?: string | { type: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
const allowed = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  '(MIT OR Apache-2.0)',
  '(BSD-2-Clause OR MIT OR Apache-2.0)',
  // json-schema 0.4.0 explicitly permits selecting BSD-3-Clause.
  '(AFL-2.1 OR BSD-3-Clause)',
]);
export function licenseAllowed(license: unknown): boolean {
  return typeof license === 'string' && allowed.has(license);
}
/** Exports can resolve package.json to a module-format stub inside dist/. */
function dependencyManifest(dependency: string, from: string): string {
  let entry: string;
  try {
    entry = require.resolve(`${dependency}/package.json`, { paths: [from] });
  } catch {
    // The Tasks package exposes named entry points only.
    const entryPoint =
      dependency === '@modelcontextprotocol/ext-tasks' ? `${dependency}/core/v2` : dependency;
    entry = require.resolve(entryPoint, { paths: [from] });
  }
  let directory = dirname(realpathSync(entry));
  while (true) {
    const path = resolve(directory, 'package.json');
    if (existsSync(path)) {
      const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
      if (manifest.name === dependency) return path;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Package manifest not found: ${dependency}`);
    directory = parent;
  }
}
export function productionLicenses(): number {
  const visited = new Set<string>();
  function inspect(path: string): void {
    const real = realpathSync(path);
    if (visited.has(real)) return;
    visited.add(real);
    const pkg = JSON.parse(readFileSync(real, 'utf8')) as Manifest;
    if (!licenseAllowed(typeof pkg.license === 'object' ? pkg.license.type : pkg.license))
      throw new Error(`Unknown or disallowed license: ${pkg.name}@${pkg.version}`);
    for (const [dependency, version] of Object.entries(pkg.dependencies ?? {})) {
      if (version.startsWith('workspace:')) continue;
      inspect(dependencyManifest(dependency, dirname(real)));
    }
  }
  for (const directory of [
    '.',
    'apps/cli',
    'packages/core',
    'packages/live',
    'packages/tools',
    'packages/agents',
    'packages/server',
    'apps/web',
  ]) {
    const path = resolve(`${directory}/package.json`);
    inspect(path);
  }
  return visited.size;
}
export function highAdvisory(input: { severity: string }[]): boolean {
  return input.some((item) => ['HIGH', 'CRITICAL'].includes(item.severity.toUpperCase()));
}

/** `bun audit --json` lists the advisories of each package: `{ package: [{ severity, … }] }`. */
export function readAdvisories(input: unknown): { severity: string }[] {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid audit response');
  return Object.entries(input).flatMap(([name, listed]: [string, unknown]) => {
    if (!Array.isArray(listed)) throw new Error(`Unknown audit format for ${name}`);
    return listed.map((value: unknown) => {
      if (
        !value ||
        typeof value !== 'object' ||
        !('severity' in value) ||
        typeof value.severity !== 'string'
      )
        throw new Error(`Unknown audit advisory format for ${name}`);
      return { severity: value.severity };
    });
  });
}

export function audit(): void {
  const result = Bun.spawnSync(['bun', 'audit', '--prod', '--json'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const advisories = readAdvisories(JSON.parse(new TextDecoder().decode(result.stdout)));
  if (highAdvisory(advisories)) throw new Error('High or critical production vulnerability');
  if (result.exitCode !== 0 && advisories.length === 0)
    throw new Error('Audit failed without a result');
  console.log(`${advisories.length} production advisories, none high or critical`);
}

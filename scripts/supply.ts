import { readFileSync, realpathSync } from 'node:fs';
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
]);
export function licenseAllowed(license: unknown): boolean {
  return typeof license === 'string' && allowed.has(license);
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
    for (const dependency of Object.keys(pkg.dependencies ?? {})) {
      inspect(require.resolve(`${dependency}/package.json`, { paths: [dirname(real)] }));
    }
  }
  for (const directory of [
    'packages/core',
    'packages/live',
    'packages/tools',
    'packages/agents',
    'packages/server',
    'apps/web',
  ]) {
    const path = resolve(`${directory}/package.json`);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
    for (const [dependency, version] of Object.entries(pkg.dependencies ?? {})) {
      if (!version.startsWith('workspace:'))
        inspect(require.resolve(`${dependency}/package.json`, { paths: [dirname(path)] }));
    }
  }
  return visited.size;
}
export function highAdvisory(input: { severity: string }[]): boolean {
  return input.some((item) => ['HIGH', 'CRITICAL'].includes(item.severity.toUpperCase()));
}

export function audit(): void {
  const result = Bun.spawnSync(['bun', 'audit', '--prod', '--json'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const text = new TextDecoder().decode(result.stdout);
  const input: unknown = JSON.parse(text);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid audit response');
  const advisories = Object.values(input).map((value: unknown) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !('severity' in value) ||
      typeof value.severity !== 'string'
    )
      throw new Error('Unknown audit advisory format');
    return { severity: value.severity };
  });
  if (highAdvisory(advisories)) throw new Error('High or critical production vulnerability');
  if (result.exitCode !== 0 && advisories.length === 0)
    throw new Error('Audit failed without a result');
  console.log(`${advisories.length} production advisories, none high or critical`);
}

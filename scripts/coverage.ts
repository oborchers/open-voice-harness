import { createCoverageMap } from 'istanbul-lib-coverage';
import type { CoverageMapData } from 'istanbul-lib-coverage';

export interface CoverageRow {
  path: string;
  lines: number;
  functions: number;
  branches: number;
  statements: number;
}
export function coverageFailures(rows: CoverageRow[]): string[] {
  return rows.flatMap((row) => {
    const core = row.path.includes('packages/core/');
    const config = row.path.endsWith('/config.ts') || row.path.endsWith('/configuration.ts');
    const floor = core
      ? config
        ? [90, 85]
        : [95, 90]
      : row.path.includes('/tools/') || row.path.includes('apps/web/audio/') || config
        ? [90, 85]
        : [85, 80];
    return row.lines < floor[0]! ||
      row.functions < floor[0]! ||
      row.statements < floor[0]! ||
      row.branches < floor[1]!
      ? [`${row.path}: coverage below ${floor.join('/')}`]
      : [];
  });
}
export async function coverageReport(
  files = ['coverage/unit.json', 'coverage/integration.json'],
): Promise<CoverageRow[]> {
  const map = createCoverageMap({});
  for (const path of files) {
    map.merge((await Bun.file(path).json()) as CoverageMapData);
  }
  return map.files().map((path) => {
    const summary = map.fileCoverageFor(path).toSummary().data;
    return {
      path: path.replace(process.cwd() + '/', ''),
      lines: Number(summary.lines.pct),
      branches: Number(summary.branches.pct),
      functions: Number(summary.functions.pct),
      statements: Number(summary.statements.pct),
    };
  });
}
export async function verifyCoverage(sharded = false): Promise<void> {
  const files = sharded
    ? ['coverage/unit.json', ...[1, 2, 3, 4].map((part) => `coverage/integration-${part}.json`)]
    : undefined;
  const rows = await coverageReport(files);
  const production = [
    ...new Bun.Glob('packages/*/src/**/*.ts').scanSync('.'),
    ...new Bun.Glob('apps/cli/**/*.ts').scanSync('.'),
    ...new Bun.Glob('apps/web/**/*.{ts,tsx}').scanSync('.'),
  ].filter((path) => !/\/(generated|contracts)\//.test(path) && !path.endsWith('.d.ts'));
  const missing = production.filter((path) => !rows.some((row) => row.path === path));
  const failures = [
    ...coverageFailures(rows),
    ...missing.map((path) => `Missing coverage: ${path}`),
  ];
  console.table(rows);
  if (failures.length) throw new Error(failures.join('\n'));
}
if (import.meta.main) await verifyCoverage(process.argv[2] === 'sharded');

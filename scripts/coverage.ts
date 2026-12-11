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
export async function coverageReport(): Promise<CoverageRow[]> {
  const map = createCoverageMap({});
  for (const path of ['coverage/unit.json', 'coverage/integration.json']) {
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
if (import.meta.main) {
  const rows = await coverageReport();
  console.table(rows);
  const failures = coverageFailures(rows);
  if (failures.length) throw new Error(failures.join('\n'));
}

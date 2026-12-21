import { parse } from '@typescript-eslint/typescript-estree';
import { join } from 'node:path';
import { withoutGitEnvironment } from './environment';

// Match max-lines with skipBlankLines/skipComments, without typed linting or directives.
export function sourceLines(source: string, path = 'source.ts'): number {
  const ast = parse(source, {
    filePath: path,
    loc: true,
    range: true,
    tokens: true,
    comment: true,
  });
  const codeStarts = new Set(ast.tokens?.map((token) => token.loc.start.line));
  const codeEnds = new Set(ast.tokens?.map((token) => token.loc.end.line));
  const commentLines = new Set<number>(source.startsWith('#!') ? [1] : []);
  for (const comment of ast.comments ?? []) {
    const start = comment.loc.start.line + Number(codeEnds.has(comment.loc.start.line));
    const end = comment.loc.end.line - Number(codeStarts.has(comment.loc.end.line));
    for (let line = start; line <= end; line++) commentLines.add(line);
  }
  return source
    .split(/\r\n|[\n\r\u2028\u2029]/u)
    .filter((line, index) => line.trim() !== '' && !commentLines.has(index + 1)).length;
}

export const maxProductionLines = 400;

export function sizeRatchetFailures(head: ReadonlyMap<string, number>): string[] {
  return [...head].flatMap(([path, lines]) =>
    lines > maxProductionLines
      ? [
          `${path}: ${lines} lines exceeds ${maxProductionLines}; extract into a sibling module of the same domain first.`,
        ]
      : [],
  );
}

export function productionSource(path: string): boolean {
  return (
    /^(packages|apps)\/.+\.(ts|tsx)$/.test(path) &&
    !/(^|\/)(node_modules|generated|dist|coverage)\//.test(path) &&
    !/\/contracts\/(generated|id-kinds)\.ts$/.test(path)
  );
}

export async function checkSizeRatchet(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): Promise<void> {
  const listed = Bun.spawnSync(
    ['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      cwd,
      env: withoutGitEnvironment(env),
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  if (listed.exitCode !== 0)
    throw new Error(`File list unavailable (git ls-files): ${listed.stderr.toString().trim()}`);
  const headSizes = new Map<string, number>();
  for (const path of new Set(listed.stdout.toString().split('\0').filter(productionSource))) {
    const file = Bun.file(join(cwd, path));
    if (!(await file.exists())) continue; // Deleted files have no current size.
    headSizes.set(path, sourceLines(await file.text(), path));
  }
  const failures = sizeRatchetFailures(headSizes);
  if (failures.length) throw new Error(`Production file growth rejected:\n${failures.join('\n')}`);
  console.log(
    `Production file size checked (${headSizes.size} files, limit ${maxProductionLines}).`,
  );
}

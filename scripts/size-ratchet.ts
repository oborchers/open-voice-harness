import { parse } from '@typescript-eslint/typescript-estree';
import { join } from 'node:path';
import { checkBase } from './check-base';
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

export function sizeRatchetFailures(
  head: ReadonlyMap<string, number>,
  base: ReadonlyMap<string, number>,
): string[] {
  return [...head].flatMap(([path, lines]) => {
    const previous = base.get(path) ?? 0;
    const limit = Math.max(previous, 400);
    return lines > limit
      ? [
          `${path}: ${lines} lines exceeds ${limit} (baseline ${previous}); extract into the domain module first.`,
        ]
      : [];
  });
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
  let base = await checkBase(env, cwd);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], {
      cwd,
      env: withoutGitEnvironment(env),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode !== 0)
      throw new Error(
        `Size baseline unavailable (git ${args.join(' ')}): ${result.stderr.toString().trim()}`,
      );
    return result.stdout.toString();
  };
  // On local main, compare its last commit plus working edits to its parent.
  // Comparing main to itself would silently accept committed growth.
  if (
    !env['GITHUB_EVENT_NAME'] &&
    !env['GITHUB_BASE_REF'] &&
    git('rev-parse', '--abbrev-ref', 'HEAD').trim() === 'main'
  )
    base = git('rev-parse', '--verify', 'HEAD^1^{commit}').trim();
  // Enumerate the tree first: a missing path is zero, a failed Git read is an error.
  const baselinePaths = new Set(git('ls-tree', '-r', '--name-only', '-z', base).split('\0'));
  const paths = new Set(
    git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
      .split('\0')
      .filter(productionSource),
  );
  const headSizes = new Map<string, number>();
  const baseSizes = new Map<string, number>();
  for (const path of paths) {
    const file = Bun.file(join(cwd, path));
    if (!(await file.exists())) continue; // Deleted files have no current size.
    const lines = sourceLines(await file.text(), path);
    headSizes.set(path, lines);
    if (lines > 400 && baselinePaths.has(path))
      baseSizes.set(path, sourceLines(git('show', `${base}:${path}`), path));
  }
  const failures = sizeRatchetFailures(headSizes, baseSizes);
  if (failures.length) throw new Error(`Production file growth rejected:\n${failures.join('\n')}`);
  console.log(`Production file growth checked against ${base} (${headSizes.size} files).`);
}

import { openSync, readSync, closeSync, statSync } from 'node:fs';
import type { JsonValue } from '@ovh/core/contracts';

const perFileBytes = 1048576;
const totalReadBytes = 16 * perFileBytes;
interface SearchBudget {
  results: JsonValue[];
  output: number;
  scanned: number;
  truncated: boolean;
  full: boolean;
}
function addResult(budget: SearchBudget, result: JsonValue, bytes: number): void {
  const size = Buffer.byteLength(JSON.stringify(result));
  if (budget.results.length >= 100 || budget.output + size > bytes) {
    budget.truncated = true;
    budget.full = true;
    return;
  }
  budget.output += size;
  budget.results.push(result);
}
function prefix(path: string, limit: number): Buffer {
  const handle = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(limit);
    return buffer.subarray(0, readSync(handle, buffer, 0, limit, 0));
  } finally {
    closeSync(handle);
  }
}
function matchFile(
  options: { path: string; fullPath: string; regex: RegExp; bytes: number },
  budget: SearchBudget,
): void {
  const buffer = prefix(options.fullPath, Math.min(perFileBytes, totalReadBytes - budget.scanned));
  budget.scanned += buffer.length;
  if (statSync(options.fullPath).size > buffer.length) budget.truncated = true;
  if (buffer.includes(0)) return;
  const lines = buffer.toString('utf8').split('\n');
  for (const [index, text] of lines.entries()) {
    if (options.regex.test(text))
      addResult(budget, { path: options.path, line: index + 1, text }, options.bytes);
    if (budget.full) break;
  }
}
export function searchFiles(options: {
  cwd: string;
  pattern: string;
  regex: RegExp | undefined;
  bytes: number;
  path: (value: string) => string;
}): JsonValue {
  const budget: SearchBudget = {
    results: [],
    output: 0,
    scanned: 0,
    truncated: false,
    full: false,
  };
  const deadline = Date.now() + 1000;
  let visited = 0;
  for (const path of new Bun.Glob(options.pattern).scanSync({
    cwd: options.cwd,
    onlyFiles: true,
  })) {
    if (
      ++visited > 1000 ||
      Date.now() > deadline ||
      budget.scanned >= totalReadBytes ||
      budget.full
    ) {
      budget.truncated = true;
      break;
    }
    const fullPath = options.path(path);
    if (options.regex)
      matchFile({ path, fullPath, regex: options.regex, bytes: options.bytes }, budget);
    else addResult(budget, path, options.bytes);
  }
  return { results: budget.results, truncated: budget.truncated };
}

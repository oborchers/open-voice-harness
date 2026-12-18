export const integrationShards = 4;

export function partitionTests(files: string[], shard: number, total: number): string[] {
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total)
    throw new Error('Invalid test shard');
  return [...files].sort().filter((_, index) => index % total === shard - 1);
}

export function integrationFiles(shard?: string): string[] {
  const files = [...new Bun.Glob('tests/integration/**/*.test.ts').scanSync('.')];
  if (!shard) return files.sort();
  if (!/^[1-4]$/.test(shard)) throw new Error(`Unknown integration shard: ${shard}`);
  return partitionTests(files, Number(shard), integrationShards);
}

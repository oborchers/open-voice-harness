export const integrationShards = 4;
const browserShards = 2;

export function partitionTests(files: string[], shard: number, total: number): string[] {
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total)
    throw new Error('Invalid test shard');
  return [...files].sort().filter((_, index) => index % total === shard - 1);
}

function shardFiles(kind: string, total: number, shard?: string): string[] {
  const files = [...new Bun.Glob(`tests/${kind}/**/*.test.ts`).scanSync('.')];
  if (!shard) return files.sort();
  if (!/^[1-9]$/.test(shard) || Number(shard) > total)
    throw new Error(`Unknown ${kind} shard: ${shard}`);
  return partitionTests(files, Number(shard), total);
}

export const integrationFiles = (shard?: string): string[] =>
  shardFiles('integration', integrationShards, shard);
export const browserFiles = (shard?: string): string[] =>
  shardFiles('browser', browserShards, shard);

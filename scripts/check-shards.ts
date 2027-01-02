export const integrationShards = 4;
export const browserShards = 4;

/**
 * Seconds per test file on GitHub's Linux runners, taken from the job logs. Only the slow files
 * are listed, so that the shards finish close together. Any other file, a new one included,
 * counts as `unlistedSeconds` and runs all the same.
 */
export const testSeconds: Readonly<Record<string, number>> = {
  'tests/browser/disturbed.test.ts': 120,
  'tests/browser/canvas-fields.test.ts': 30,
  'tests/browser/call-control.test.ts': 81,
  'tests/browser/history-scroll.test.ts': 54,
  'tests/browser/jump-to-end.test.ts': 64,
  'tests/browser/setup.test.ts': 43,
  'tests/browser/call-dock.test.ts': 42,
  'tests/browser/history-window.test.ts': 38,
  'tests/browser/html-sheet.test.ts': 36,
  'tests/browser/media-sheet.test.ts': 35,
  'tests/browser/single-call-key.test.ts': 23,
  'tests/browser/artifact.test.ts': 22,
  'tests/browser/voice-choices.test.ts': 20,
  'tests/browser/client-diagnostics.test.ts': 19,
  'tests/browser/composer-layout.test.ts': 18,
  'tests/browser/call-fullscreen.test.ts': 16,
  'tests/browser/typed-after-call.test.ts': 15,
  'tests/browser/back-layers.test.ts': 14,
  'tests/browser/conversation-export.test.ts': 13,
  'tests/browser/call-cost.test.ts': 13,
  'tests/browser/composer-scroll.test.ts': 12,
  'tests/browser/touch-tooltips.test.ts': 11,
  'tests/browser/tool-groups.test.ts': 10,
  'tests/browser/working-tone.test.ts': 9,
  'tests/browser/settings.test.ts': 8,
  'tests/browser/hangup-scroll.test.ts': 20,
  'tests/browser/seen-rows.test.ts': 44,
  'tests/integration/distribution.test.ts': 43,
  'tests/integration/mcp-client-tasks.test.ts': 40,
  'tests/integration/recovery-process.test.ts': 37,
  'tests/integration/tool-choice-probe.test.ts': 22,
  'tests/integration/mcp-unreachable.test.ts': 19,
  'tests/integration/agent-continuation.test.ts': 17,
  'tests/integration/oidc.test.ts': 17,
  'tests/integration/audio.test.ts': 14,
  'tests/integration/call-roundtrip.test.ts': 14,
  'tests/integration/conversation-updates.test.ts': 13,
  'tests/integration/recovery-sensitivity.test.ts': 13,
  'tests/integration/web-dom-order.test.ts': 12,
  'tests/integration/acp-model-choice.test.ts': 11,
  'tests/integration/mcp-cli.test.ts': 11,
  'tests/integration/mcp-settings.test.ts': 11,
};
const unlistedSeconds = 4;

/** Places the slowest file first, each into the shard with the least time so far. */
export function partitionTests(
  files: string[],
  shard: number,
  total: number,
  seconds = testSeconds,
): string[] {
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total)
    throw new Error('Invalid test shard');
  const weight = (file: string) => seconds[file] ?? unlistedSeconds;
  const parts = Array.from({ length: total }, () => ({ load: 0, files: [] as string[] }));
  for (const file of [...files].sort().sort((a, b) => weight(b) - weight(a))) {
    const lightest = parts.reduce((least, part) => (part.load < least.load ? part : least));
    lightest.load += weight(file);
    lightest.files.push(file);
  }
  return parts[shard - 1]!.files.sort();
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

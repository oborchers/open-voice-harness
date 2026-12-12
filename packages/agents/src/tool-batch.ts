import type { LiveTool, ModelStep } from '@ovh/core/contracts';

/** Consecutive catalogued reads may overlap. Every other call is an ordering barrier. */
export async function runToolBatch<T>(
  calls: ModelStep['toolCalls'],
  tools: readonly LiveTool[],
  run: (call: ModelStep['toolCalls'][number], index: number) => Promise<T>,
): Promise<T[]> {
  const reads = new Set(tools.filter((tool) => tool.effect === 'read').map((tool) => tool.name));
  const results: T[] = [];
  let pending: Promise<T>[] = [];
  for (const [index, call] of calls.entries()) {
    if (reads.has(call.name)) {
      pending.push(Promise.resolve().then(() => run(call, index)));
    } else {
      results.push(...(await Promise.all(pending)));
      pending = [];
      results.push(await run(call, index));
    }
  }
  results.push(...(await Promise.all(pending)));
  return results;
}

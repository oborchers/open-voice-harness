import type { LiveTool, ModelStep, ToolSchedule } from '@ovh/core/contracts';

/** Consecutive catalogued reads may overlap. Every other call is an ordering barrier. */
export function runToolBatch<T>(
  calls: ModelStep['toolCalls'],
  tools: readonly LiveTool[],
  run: (call: ModelStep['toolCalls'][number], index: number) => Promise<T>,
): Promise<T[]> {
  return new ToolOrder().batch(calls, tools, (call, index, schedule) =>
    schedule(() => run(call, index)),
  );
}

/** A live connection shares the same barriers across all its response groups. */
export class ToolOrder {
  private readonly reads = new Set<Promise<unknown>>();
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private barrier: Promise<unknown> = Promise.resolve()) {}

  follow(): ToolOrder {
    // A cancelled or failed round can still contain handlers that have not returned.
    return new ToolOrder(Promise.allSettled([this.barrier, ...this.pending]));
  }

  batch<T>(
    calls: ModelStep['toolCalls'],
    tools: readonly LiveTool[],
    prepare: (
      call: ModelStep['toolCalls'][number],
      index: number,
      schedule: ToolSchedule,
    ) => Promise<T>,
  ): Promise<T[]> {
    const reads = new Set(tools.filter((tool) => tool.effect === 'read').map((tool) => tool.name));
    return Promise.all(
      calls.map((call, index) => {
        const read = reads.has(call.name);
        return prepare(call, index, (run) => this.schedule(read, run));
      }),
    );
  }

  private schedule<T>(read: boolean, run: () => Promise<T>): Promise<T> {
    const result = (read ? this.barrier : Promise.all([this.barrier, ...this.reads])).then(run);
    if (read) this.reads.add(result);
    else {
      this.reads.clear();
      this.barrier = result;
    }
    this.pending.add(result);
    const release = () => {
      this.reads.delete(result);
      this.pending.delete(result);
    };
    void result.then(release, release);
    return result;
  }
}

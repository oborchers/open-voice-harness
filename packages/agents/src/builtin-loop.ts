import { runToolBatch } from './tool-batch';
import type {
  ModelCapabilities,
  ExternalEnvelope,
  LiveTool,
  ModelStep,
  ModelTurn,
} from '@ovh/core/contracts';
import { BuiltinContext } from './builtin-context';
import { BuiltinBudget } from './builtin-budget';
import { abortLoop, bounded, BuiltinFailure, contextError, loopFailure } from './builtin-state';
import type { LoopOutcome, LoopPorts, LoopRun, UsageObserver } from './builtin-state';
export { abortLoop, builtinDefaults, loopFailure } from './builtin-state';
export type { LoopOutcome, LoopPorts, LoopRun } from './builtin-state';

async function modelWork<T>(ports: LoopPorts, run: LoopRun, work: () => Promise<T>): Promise<T> {
  const timeout = ports.limits?.stepTimeoutMs;
  const stop =
    timeout === undefined
      ? undefined
      : ports.scheduler.after(timeout, () => abortLoop(ports, run, 'step_timeout'));
  try {
    return await bounded(work(), run.controller.signal);
  } finally {
    stop?.();
  }
}
async function effects(
  ports: LoopPorts,
  run: LoopRun,
  tools: LiveTool[],
  response: ModelStep,
  step: number,
): Promise<ExternalEnvelope[] | undefined> {
  run.effectPending = true;
  const signal = run.controller.signal;
  const results = await bounded(
    runToolBatch(response.toolCalls, tools, (call, index) => {
      signal.throwIfAborted();
      return ports.effects.run(
        { taskId: run.input.taskId, step, index, name: call.name, input: call.input },
        signal,
        tools.map((tool) => tool.name),
      );
    }),
    signal,
  );
  signal.throwIfAborted();
  run.effectPending = false;
  return results.every((result): result is ExternalEnvelope => result !== undefined)
    ? results
    : undefined;
}
function session(ports: LoopPorts, run: LoopRun, observe: UsageObserver) {
  return ports.model.capabilities
    ? modelWork(ports, run, () => ports.model.capabilities!(run.controller.signal)).then(
        (capabilities) => inference(ports, run, observe, capabilities),
      )
    : inference(ports, run, observe, {
        warning: 'Model context window unknown; provider context errors trigger compaction.',
      });
}
function inference(
  ports: LoopPorts,
  run: LoopRun,
  observe: UsageObserver,
  capabilities: ModelCapabilities,
) {
  const signal = run.controller.signal;
  const budget = new BuiltinBudget(capabilities, ports.limits ?? {});
  const infer = async (turn: ModelTurn, onText?: (delta: string) => void) => {
    budget.check();
    if (
      ports.limits?.maxContextChars !== undefined &&
      JSON.stringify(turn).length > ports.limits.maxContextChars
    )
      throw new BuiltinFailure('context_limit');
    const response = await modelWork(ports, run, () => ports.model.turn(turn, signal, onText));
    signal.throwIfAborted();
    budget.observe(response);
    observe({ ...budget.usage });
    return response;
  };
  observe({ ...budget.usage });
  return { budget, infer };
}
/** Limits are opt-in. Context recovery never repeats an effect. */
export async function builtinLoop(
  ports: LoopPorts,
  run: LoopRun,
  /** Read for each step, so that a tool that a search just found can be called next. */
  offered: () => LiveTool[],
  observers: { usage: UsageObserver; text: (text: string) => void },
): Promise<LoopOutcome> {
  const signal = run.controller.signal;
  const observe = observers.usage;
  const pending = session(ports, run, observe);
  const { budget, infer } = pending instanceof Promise ? await pending : pending;
  const context = new BuiltinContext(ports.envelope);
  let tools = offered();
  const base = () => ({
    instructions: ports.instructions,
    task: run.input.prompt,
    ...(run.input.attachments ? { attachments: run.input.attachments } : {}),
    tools,
    ...budget.outputSettings(),
  });
  let calls = 0,
    uncertain = false,
    partial = '';
  try {
    for (let step = 0; ; step++) {
      signal.throwIfAborted();
      explicitLimit(ports.limits?.maxSteps, step + 1, 'step_limit');
      budget.check();
      tools = offered();
      let response: ModelStep;
      let streamed = '';
      try {
        response = await infer(context.turn(base()), (delta) => {
          if (signal.aborted) return;
          streamed += delta;
          observers.text(streamed);
        });
      } catch (error) {
        if (!contextError(error)) throw error;
        await context.relieve(base(), budget.usage, infer);
        step--;
        continue;
      }
      partial = response.text;
      context.observe();
      if (response.finish === 'limit') return loopFailure('output_limit', partial);
      if (!response.toolCalls.length)
        return { state: uncertain ? 'unknown' : 'completed', output: partial };
      calls += response.toolCalls.length;
      explicitLimit(ports.limits?.maxCalls, calls, 'call_limit');
      const results = await effects(ports, run, tools, response, step);
      if (!results) return { state: 'unknown', output: JSON.stringify({ kind: 'effect_unknown' }) };
      uncertain ||= results.some(
        (result) => (JSON.parse(result.text) as { status?: string }).status === 'unknown',
      );
      context.exchanges.push({ response, results });
    }
  } catch (error) {
    if (!(error instanceof BuiltinFailure)) throw error;
    return loopFailure(error.message, partial);
  } finally {
    observe({ ...budget.usage });
  }
}

function explicitLimit(limit: number | undefined, used: number, kind: string): void {
  if (limit !== undefined && used > limit) throw new BuiltinFailure(kind);
}

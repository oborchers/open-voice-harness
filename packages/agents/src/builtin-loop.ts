import type {
  AgentSubmission,
  BuiltinLimits,
  ExternalEnvelope,
  LiveTool,
  ModelExchange,
  ModelProvider,
  ModelStep,
  ProfileText,
  Scheduler,
  TaskEffectGate,
} from '@ovh/core/contracts';

export const builtinDefaults = {
  maxSteps: 8,
  maxCalls: 32,
  maxTokens: 16000,
  maxContextChars: 64000,
  maxOutputTokens: 2000,
  taskTimeoutMs: 120000,
  stepTimeoutMs: 30000,
};
export type LoopReason = 'cancel' | 'task_timeout' | 'step_timeout';
export interface LoopRun {
  input: AgentSubmission;
  controller: AbortController;
  effectPending: boolean;
  reason?: LoopReason;
}
export interface LoopOutcome {
  state: 'completed' | 'failed' | 'cancelled' | 'unknown';
  output: string;
}
export interface LoopPorts {
  model: ModelProvider;
  instructions: ProfileText;
  effects: TaskEffectGate;
  scheduler: Scheduler;
  limits?: BuiltinLimits;
}
export function loopFailure(
  kind:
    | 'context_limit'
    | 'token_limit'
    | 'output_limit'
    | 'call_limit'
    | 'step_limit'
    | 'model_error'
    | 'task_timeout'
    | 'step_timeout',
): LoopOutcome {
  return { state: 'failed', output: JSON.stringify({ kind, status: 'failed' }) };
}
export function abortLoop(ports: LoopPorts, run: LoopRun, reason: LoopReason): void {
  if (run.controller.signal.aborted) return;
  run.reason = reason;
  run.controller.abort();
  ports.effects.cancel(run.input.taskId);
}
/** An uncooperative model or remote effect cannot hold the loop past its deadline. */
async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let rejectAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = () => reject(new Error('Task interrupted'));
  });
  signal.addEventListener('abort', rejectAbort, { once: true });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', rejectAbort);
  }
}
export async function builtinLoop(
  ports: LoopPorts,
  run: LoopRun,
  tools: LiveTool[],
): Promise<LoopOutcome> {
  const limits = { ...builtinDefaults, ...ports.limits };
  const exchanges: ModelExchange[] = [];
  const signal = run.controller.signal;
  let calls = 0,
    tokens = 0,
    uncertain = false;
  for (let step = 0; step < limits.maxSteps; step++) {
    signal.throwIfAborted();
    if (tokens >= limits.maxTokens) return loopFailure('token_limit');
    const turn = {
      instructions: ports.instructions,
      task: run.input.prompt,
      exchanges,
      tools,
      maxOutputTokens: Math.min(limits.maxOutputTokens, limits.maxTokens - tokens),
    };
    if (JSON.stringify(turn).length > limits.maxContextChars) return loopFailure('context_limit');
    const stop = ports.scheduler.after(limits.stepTimeoutMs, () =>
      abortLoop(ports, run, 'step_timeout'),
    );
    let response: ModelStep;
    try {
      response = await bounded(ports.model.turn(turn, signal), signal);
    } finally {
      stop();
    }
    signal.throwIfAborted();
    tokens += response.tokens ?? 0;
    if (tokens > limits.maxTokens) return loopFailure('token_limit');
    if (response.finish === 'limit') return loopFailure('output_limit');
    if (!response.toolCalls.length)
      return { state: uncertain ? 'unknown' : 'completed', output: response.text };
    const results: ExternalEnvelope[] = [];
    for (const [index, call] of response.toolCalls.entries()) {
      signal.throwIfAborted();
      if (calls++ >= limits.maxCalls) return loopFailure('call_limit');
      run.effectPending = true;
      const result = await bounded(
        ports.effects.run(
          { taskId: run.input.taskId, step, index, name: call.name, input: call.input },
          signal,
          tools.map((tool) => tool.name),
        ),
        signal,
      );
      signal.throwIfAborted();
      run.effectPending = false;
      if (!result) return { state: 'unknown', output: JSON.stringify({ kind: 'effect_unknown' }) };
      uncertain ||= (JSON.parse(result.text) as { status?: string }).status === 'unknown';
      results.push(result);
    }
    exchanges.push({ response, results });
  }
  return loopFailure('step_limit');
}

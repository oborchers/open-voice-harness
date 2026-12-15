import type {
  AgentSubmission,
  BuiltinLimits,
  BuiltinUsage,
  ExternalEnvelope,
  ModelProvider,
  ProfileText,
  Scheduler,
  TaskEffectGate,
} from '@ovh/core/contracts';

export const builtinDefaults = { maxConcurrentTasks: 4 };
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
  envelope: (text: string) => ExternalEnvelope;
  limits?: BuiltinLimits;
}
export class BuiltinFailure extends Error {}
export function loopFailure(kind: string, partial = ''): LoopOutcome {
  return {
    state: 'failed',
    output: JSON.stringify({ kind, status: 'failed', ...(partial ? { partial } : {}) }),
  };
}
export function abortLoop(
  ports: Pick<LoopPorts, 'effects'>,
  run: LoopRun,
  reason: LoopReason,
): void {
  if (run.controller.signal.aborted) return;
  run.reason = reason;
  run.controller.abort();
  ports.effects.cancel(run.input.taskId);
}
/** An uncooperative model or remote effect cannot hold a cancelled task. */
export async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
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
export function contextError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const value = error as Error & { responseBody?: string };
  return /context[_ ](?:length[_ ]exceeded|limit|window)|maximum context|too many (?:input )?tokens|prompt is too long|input (?:is )?too long/i.test(
    `${value.message} ${value.responseBody ?? ''}`,
  );
}
export type UsageObserver = (usage: BuiltinUsage) => void;

import { InputError } from '@ovh/core/contracts';
import type { JsonValue, Scheduler, TaskText } from '@ovh/core/contracts';
import { AcpRemoteError, object, type AgentRpc } from './rpc';

/**
 * Steering is an extension outside ACP v1. An agent offers it in its own initialize answer as
 * `_meta.steering.supported`. The method and its outcomes stay in this module.
 */
const method = '_session/steering';
const answerDeadlineMs = 30_000;
/** JSON-RPC errors that refuse a request before it does anything. */
const refusals = new Set<JsonValue | undefined>([-32600, -32601, -32602, -32002]);
const notTaken =
  'the agent has no running turn that takes it. If the task has finished, the addition needs a new task; none was started';

export class AcpSteering {
  offered = false;
  private pending = 0;
  private drained: (() => void)[] = [];

  /** The operation deadline of the agent. Unset takes the default, zero means none. */
  constructor(private readonly timeoutMs: number | undefined) {}

  observe(initialized: { [key: string]: JsonValue }): void {
    this.offered = object(object(initialized['_meta'])['steering'])['supported'] === true;
  }


  /**
   * Resolves when the agent took the text into its running turn. An InputError means that it
   * certainly did not. Any other failure leaves that open.
   */
  async send(rpc: AgentRpc, sessionId: string, prompt: TaskText): Promise<void> {
    this.pending++;
    try {
      const answer = await rpc.request(
        method,
        {
          sessionId,
          prompt: [{ type: 'text', text: prompt }],
          // Without this an agent may start a turn of its own, which no task follows.
          _meta: { steering: { idleBehavior: 'promptRequired' } },
        },
        this.timeoutMs ?? answerDeadlineMs,
      );
      const outcome = object(answer)['outcome'];
      if (outcome === 'promptRequired') throw new InputError(notTaken);
      if (outcome !== 'injected') throw new Error('ACP steering outcome unknown');
    } catch (error) {
      if (error instanceof AcpRemoteError && refusals.has(error.code))
        throw new InputError('the agent refused it', { cause: error });
      throw error;
    } finally {
      if (--this.pending === 0) this.drained.splice(0).forEach((run) => run());
    }
  }

  /**
   * The turn can end before the agent answers. Its process stays until that answer is read, but no
   * longer than the default deadline: it holds a process slot and has nothing left to do.
   */
  whenAnswered(scheduler: Scheduler, run: () => void): void {
    if (this.pending === 0) return run();
    const stop = scheduler.after(answerDeadlineMs, run);
    this.drained.push(() => {
      stop();
      run();
    });
  }
}

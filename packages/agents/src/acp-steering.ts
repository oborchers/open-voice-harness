import { InputError } from '@ovh/core/contracts';
import type { JsonValue, TaskText } from '@ovh/core/contracts';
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

  observe(initialized: { [key: string]: JsonValue }): void {
    this.offered = object(object(initialized['_meta'])['steering'])['supported'] === true;
  }

  /**
   * Resolves when the agent took the text into its running turn. An InputError means that it
   * certainly did not. Any other failure leaves that open.
   */
  async send(rpc: AgentRpc, sessionId: string, prompt: TaskText, timeoutMs: number): Promise<void> {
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
        timeoutMs || answerDeadlineMs,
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

  /** The turn can end before the agent answers. Its process stays until that answer is read. */
  whenAnswered(run: () => void): void {
    if (this.pending === 0) run();
    else this.drained.push(run);
  }
}

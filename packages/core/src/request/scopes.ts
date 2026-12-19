import { InputError } from '../contracts';
import type { PendingInput, RequestAnswer } from '../contracts';

/** Deliberately never backed by Store: even a resumed session starts without grants. */
export class ApprovalScopes {
  private readonly grants = new Map<string, { taskId?: string }[]>();
  private closed = false;
  sessionVersion = 0;
  normalize(input: PendingInput, answer: RequestAnswer): RequestAnswer {
    if (answer.outcome !== 'answered') {
      const single = { ...answer };
      delete single.scope;
      return single;
    }
    const selected = input.options.find((option) => option.id === answer.optionId);
    if (input.kind === 'permission' && selected?.kind === 'allow_always') {
      const once = input.options.find((option) => option.kind === 'allow_once');
      if (!once) throw new InputError('Persistent permission is unavailable');
      answer = { ...answer, optionId: once.id };
    }
    if (answer.scope && answer.scope !== 'once') {
      const allowed = input.options.find((option) => option.id === answer.optionId);
      if (allowed?.kind !== 'allow_once' || !this.key(input))
        throw new InputError('This request supports only a single-use answer');
      if (answer.scope === 'task' && !input.taskId)
        throw new InputError('Task scope requires a task');
    }
    return answer;
  }
  answer(input: PendingInput): RequestAnswer | undefined {
    const key = this.key(input);
    const option = input.options.find((option) => option.kind === 'allow_once');
    if (!key || !option || this.closed) return;
    const grant = this.grants
      .get(key)
      ?.find((entry) => !entry.taskId || entry.taskId === input.taskId);
    if (!grant) return;
    return {
      requestId: input.requestId,
      outcome: 'answered',
      optionId: option.id,
      scope: grant.taskId ? 'task' : 'session',
    };
  }
  remember(input: PendingInput, answer: RequestAnswer, version: number): void {
    const key = this.key(input);
    if (
      !key ||
      this.closed ||
      !answer.scope ||
      answer.scope === 'once' ||
      (answer.scope === 'session' && version !== this.sessionVersion)
    )
      return;
    const entries = this.grants.get(key) ?? [];
    const taskId = answer.scope === 'task' ? input.taskId : undefined;
    if (!entries.some((entry) => entry.taskId === taskId)) entries.push(taskId ? { taskId } : {});
    this.grants.set(key, entries);
  }
  expireTask(taskId: string): void {
    for (const [key, entries] of this.grants) {
      const remaining = entries.filter((entry) => entry.taskId !== taskId);
      if (remaining.length) this.grants.set(key, remaining);
      else this.grants.delete(key);
    }
  }
  endSession(): void {
    this.sessionVersion++;
    for (const [key, entries] of this.grants) {
      const remaining = entries.filter((entry) => entry.taskId !== undefined);
      if (remaining.length) this.grants.set(key, remaining);
      else this.grants.delete(key);
    }
  }
  close(): void {
    this.closed = true;
    this.grants.clear();
  }
  private key(input: PendingInput): string | undefined {
    if (input.kind !== 'permission' || !input.approval || input.correlationId.startsWith('cancel:'))
      return;
    const { action, target, context } = input.approval;
    return JSON.stringify([input.source, action, target, context]);
  }
}

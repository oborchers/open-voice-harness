import { parseId } from '@ovh/core/contracts';
import type {
  ApprovalTargetResolver,
  Clock,
  Identity,
  JsonValue,
  PendingInput,
  RequestAnswer,
  TaskId,
} from '@ovh/core/contracts';
import { AgentRpc, object, text } from './rpc';

export class AcpRequests {
  private session = '';
  workingFolder = '';
  private taskId: TaskId | undefined;
  private generation = 0;
  private timeoutMs = 0;
  private readonly tools = new Map<string, { [key: string]: JsonValue }>();
  private readonly pending = new Map<
    string,
    { id: JsonValue; permission: boolean; options: { id: string; kind: string }[] }
  >();
  constructor(
    private readonly ports: {
      approvalTarget?: ApprovalTargetResolver;
      rpc: AgentRpc;
      clock: Clock;
      ids: Identity;
      emit: (input: PendingInput) => void;
    },
  ) {}
  begin(session: string, taskId: TaskId, generation: number, timeoutMs: number): void {
    this.close();
    this.session = session;
    this.taskId = taskId;
    this.generation = generation;
    this.timeoutMs = timeoutMs;
  }
  update(update: { [key: string]: JsonValue }): void {
    if (update['sessionUpdate'] !== 'tool_call' && update['sessionUpdate'] !== 'tool_call_update')
      return;
    const id = text(update['toolCallId']);
    this.tools.set(id, { ...this.tools.get(id), ...update });
  }
  receive(method: string, params: { [key: string]: JsonValue }, id: JsonValue): void {
    if (!['session/request_permission', 'elicitation/create'].includes(method)) {
      this.ports.rpc.unsupported(id);
      return;
    }
    const permission = method === 'session/request_permission';
    if (!this.taskId) {
      this.ports.rpc.reply(id, cancelled(permission));
      return;
    }
    if (!permission && params['mode'] !== 'form') {
      this.ports.rpc.unsupported(id);
      return;
    }
    const tool = object(params['toolCall']);
    const details = permission ? { ...this.tools.get(text(tool['toolCallId'])), ...tool } : params;
    const rawOptions = Array.isArray(params['options']) ? params['options'] : [];
    const options = rawOptions.map((option) => {
      const value = object(option);
      return { id: text(value['optionId']), label: text(value['name']), kind: text(value['kind']) };
    });
    const requestId = parseId('req', this.ports.ids.next('req'));
    this.pending.set(requestId, { id, permission, options });
    const approval = permission
      ? this.ports.approvalTarget?.(details, this.workingFolder)
      : undefined;
    this.ports.emit({
      requestId,
      source: this.session,
      correlationId: JSON.stringify(id),
      kind: permission ? 'permission' : 'input',
      question: permission ? text(details['title']) : text(params['message']),
      options,
      details,
      ...(approval ? { approval } : {}),
      ...(this.timeoutMs > 0
        ? { expiresAt: new Date(Date.parse(this.ports.clock.now()) + this.timeoutMs).toISOString() }
        : {}),
      taskId: this.taskId,
      backendGen: this.generation,
    });
  }
  answer(answer: RequestAnswer): Promise<void> {
    const pending = this.pending.get(answer.requestId);
    if (!pending) return Promise.reject(new Error('Request is not open'));
    let result: JsonValue;
    if (pending.permission) {
      if (
        answer.outcome === 'answered' &&
        (!answer.optionId || !pending.options.some((option) => option.id === answer.optionId))
      )
        return Promise.reject(new Error('Unknown permission option'));
      let optionId = answer.optionId;
      if (pending.options.find((option) => option.id === optionId)?.kind === 'allow_always') {
        optionId = pending.options.find((option) => option.kind === 'allow_once')?.id;
        if (!optionId) return Promise.reject(new Error('Persistent permission is unavailable'));
      }
      result = {
        outcome:
          answer.outcome === 'answered'
            ? { outcome: 'selected', optionId: optionId! }
            : { outcome: 'cancelled' },
      };
    } else
      result =
        answer.outcome === 'answered'
          ? { action: 'accept', content: answer.content ?? { answer: answer.text ?? '' } }
          : { action: answer.outcome === 'timeout' ? 'cancel' : 'decline' };
    this.ports.rpc.reply(pending.id, result);
    this.pending.delete(answer.requestId);
    return Promise.resolve();
  }
  get waiting(): boolean {
    return this.pending.size > 0;
  }
  cancel(): void {
    try {
      for (const pending of this.pending.values())
        this.ports.rpc.reply(pending.id, cancelled(pending.permission));
    } finally {
      this.close();
    }
  }
  close(): void {
    this.taskId = undefined;
    this.pending.clear();
    this.tools.clear();
  }
}

function cancelled(permission: boolean): JsonValue {
  return permission ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' };
}

import { InputError, parseId } from '@ovh/core/contracts';
import type {
  AnswerInput,
  JsonValue,
  RequestAnswer,
  TaskText,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import type { AgentToolService } from './status';

/** Ports behind `answer`. The message port is absent when back-channel messages are off. */
export interface AnswerPorts {
  agents: Pick<AgentToolService, 'steer'>;
  prompt: (text: string) => TaskText;
  answer: (value: RequestAnswer) => Promise<RequestAnswer>;
  message?: (id: string, text: string, context?: ToolExecutionContext) => Promise<RequestAnswer>;
}

function required(value: string | undefined, id: string): string {
  if (value === undefined || value === '') throw new InputError(`Answer ${id} with text`);
  return value;
}

/** One answer tool. The ID prefix names the target, so no field repeats it. */
export async function answer(
  ports: AnswerPorts,
  input: AnswerInput,
  context?: ToolExecutionContext,
): Promise<JsonValue> {
  const { id } = input;
  if (id.startsWith('req_')) return { ...(await ports.answer(requestAnswer(input))) };
  if (id.startsWith('msg_')) {
    if (!ports.message) throw new InputError('Back-channel messages are unavailable');
    return { ...(await ports.message(id, required(input.text, id), context)) };
  }
  if (id.startsWith('task_')) {
    const taskId = parseId('task', id);
    await ports.agents.steer(taskId, ports.prompt(required(input.text, id)), context?.voiceCallId);
    return { taskId, state: 'requested' };
  }
  throw new InputError('Unknown ID. Use a req_, msg_ or task_ ID from status.');
}

function requestAnswer(input: AnswerInput): RequestAnswer {
  const result: RequestAnswer = {
    requestId: parseId('req', input.id),
    outcome: input.decline ? 'declined' : 'answered',
  };
  if (input.scope) result.scope = input.scope;
  if (input.option_id !== undefined) result.optionId = input.option_id;
  if (input.text !== undefined) result.text = input.text;
  if (input.content_json !== undefined)
    result.content = JSON.parse(input.content_json) as JsonValue;
  return result;
}

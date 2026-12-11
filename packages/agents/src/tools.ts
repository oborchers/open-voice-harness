import { parseId } from '@ovh/core/contracts';
import type {
  JsonValue,
  ProfileText,
  RequestAnswer,
  TaskId,
  ToolRegistration,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { agentDefinitions } from './generated/tools';

/** Structural service port keeps adapters independent of core implementation. */
export interface AgentToolService {
  list(): JsonValue;
  start(name: string): Promise<JsonValue>;
  submit(name: string, prompt: ProfileText, key: string): { taskId: string; state: string };
  status(taskId: TaskId): Promise<{ state: string; output: string }>;
  fetchResult(taskId: TaskId): Promise<{ state: string; output: string }>;
  cancel(taskId: TaskId): Promise<'requested'>;
  steer(taskId: TaskId, prompt: ProfileText): Promise<void>;
}
function taskId(value: string) {
  return parseId('task', value);
}
export function registerAgentTools(ports: {
  registry: ToolRegistration;
  agents: AgentToolService;
  answer: (value: RequestAnswer) => Promise<RequestAnswer>;
  prompt: (text: string) => ProfileText;
  askAnswer?: (id: string, text: string) => Promise<RequestAnswer>;
}): void {
  const handlers: { [name: string]: (args: { [key: string]: JsonValue }) => Promise<JsonValue> } = {
    agent_list: () => Promise.resolve(ports.agents.list()),
    agent_start: (args) => ports.agents.start(text(args['agent'])),
    agent_submit: (args) =>
      Promise.resolve({
        ...ports.agents.submit(
          text(args['agent']),
          ports.prompt(text(args['prompt'])),
          text(args['idempotency_key']),
        ),
      }),
    agent_status: async (args) => ({
      ...(await ports.agents.status(taskId(text(args['task_id'])))),
    }),
    agent_result: async (args) => ({
      ...(await ports.agents.fetchResult(taskId(text(args['task_id'])))),
    }),
    agent_cancel: async (args) => ({
      state: await ports.agents.cancel(taskId(text(args['task_id']))),
    }),
    agent_steer: async (args) => {
      await ports.agents.steer(taskId(text(args['task_id'])), ports.prompt(text(args['prompt'])));
      return { state: 'requested' };
    },
    ask_answer: async (args) => {
      return { ...(await ports.askAnswer!(text(args['msg_id']), text(args['answer']))) };
    },
    request_answer: async (args) => ({ ...(await ports.answer(requestAnswer(args))) }),
  };
  for (const definition of agentDefinitions) {
    if (definition.name === 'ask_answer' && !ports.askAnswer) continue;
    ports.registry.register(definition, (input) => handlers[definition.name]!(object(input)));
  }
}
function requestAnswer(args: { [key: string]: JsonValue }): RequestAnswer {
  const outcome = args['outcome'];
  if (outcome !== 'answered' && outcome !== 'declined') throw new Error('Invalid answer outcome');
  const answer: RequestAnswer = { requestId: parseId('req', text(args['request_id'])), outcome };
  if (typeof args['option_id'] === 'string') answer.optionId = args['option_id'];
  if (typeof args['text'] === 'string') answer.text = args['text'];
  if (typeof args['content_json'] === 'string')
    answer.content = JSON.parse(args['content_json']) as JsonValue;
  return answer;
}

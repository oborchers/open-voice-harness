import type { TaskId, TaskToolResultInput, ToolCallData } from '@ovh/core/contracts';
import { builtinDefinitions } from './generated/builtins';
import type { Tools } from './registry';

export function registerTaskResult(
  tools: Tools,
  results: (taskId: TaskId) => { name: string; result: NonNullable<ToolCallData['result']> }[],
): void {
  const descriptor = builtinDefinitions.find(({ name }) => name === 'task_tool_result')!;
  tools.registerTool(
    descriptor,
    (input, _signal, context) => {
      const taskId = context?.taskId;
      if (!taskId) throw new Error('Tool results can only be read by the originating task');
      const { id, offset = 0, length = 16_000 } = input as unknown as TaskToolResultInput;
      const entries = results(taskId);
      const content =
        id === undefined
          ? entries
              .filter(({ name }) => name !== 'task_tool_result')
              .map(({ name, result }) => ({ name, id: result.id, length: result.text.length }))
          : entries.find(({ result }) => result.id === id)?.result.text;
      if (content === undefined) throw new Error('Unknown result reference for this task');
      const end = Math.min(offset + length, content.length);
      return Promise.resolve({
        content: content.slice(offset, end),
        nextOffset: end < content.length ? end : null,
      });
    },
    'tool:task_tool_result',
    undefined,
    true,
  );
}

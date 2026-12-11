import type { Messages } from '@ovh/core';
import { callMessageTool, messageTools } from './mcp-tools';
import { McpError, complete, requireTasks, taskState, tasksExtension } from './mcp-task';

export class McpDispatch {
  constructor(private readonly messages: Messages) {}
  async call(
    method: string,
    params: Record<string, unknown>,
    context: { sender: string; key: string; signal: AbortSignal },
  ): Promise<Record<string, unknown>> {
    switch (method) {
      case 'server/discover':
        return complete({
          supportedVersions: ['2026-07-28'],
          _meta: {
            'io.modelcontextprotocol/serverInfo': { name: 'open-voice-harness', version: '0.0.0' },
          },
          capabilities: { tools: {}, ...tasksExtension },
        });
      case 'ping':
        return complete();
      case 'tools/list':
        return complete({ tools: messageTools });
      case 'tools/call':
        return callMessageTool(this.messages, params, context);
      case 'tasks/get':
      case 'tasks/cancel':
      case 'tasks/update': {
        requireTasks(params);
        const id = params['taskId'];
        if (typeof id !== 'string') throw new McpError(-32602, 'taskId required');
        const view = this.messages.get(id, context.sender);
        if (method === 'tasks/cancel') {
          this.messages.cancel(id, context.sender);
          return complete();
        }
        // Voice owns input. No client inputRequests are issued; unknown response keys are ignored.
        if (method === 'tasks/update') return complete();
        return complete(taskState(view));
      }
      default:
        throw new McpError(-32601, 'Method not found');
    }
  }
}

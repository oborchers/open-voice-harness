import { agentJobTools } from './generated/agent-job-tools';
import { callJobTool, jobState, JobAccessError, type AgentJobs, type JobAccess } from './mcp-jobs';
import { parseId } from '@ovh/core/contracts';
import { agentStatusTool } from './generated/agent-status';
import type { AgentResult, TaskId, HttpMcpBridge, JsonValue } from '@ovh/core/contracts';
import type { Messages } from '@ovh/core';
import { callMessageTool, messageTools } from './mcp-tools';
import { McpError, complete, requireTasks, taskState, tasksExtension } from './mcp-task';

interface ToolContext {
  sender: string;
  key: string;
  signal: AbortSignal;
  correlation?: string;
  access?: JobAccess;
}

const remoteTools = new Set([
  'notify',
  'ask',
  'messages/get',
  'messages/cancel',
  'agent_status',
  'agent_result',
  'agent_cancel',
]);

function allowedTool(name: unknown, access?: JobAccess): boolean {
  if (!access?.remote) return true;
  return (
    typeof name === 'string' &&
    (remoteTools.has(name) || (name === 'agent_submit' && access.submit))
  );
}

export class McpDispatch {
  constructor(
    private readonly messages: Messages,
    private readonly agentStatus?: (id: TaskId, principal: string) => Promise<AgentResult>,
    private readonly http?: HttpMcpBridge,
    private readonly jobs?: AgentJobs,
  ) {}
  async call(
    method: string,
    params: Record<string, unknown>,
    context: ToolContext,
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
        return complete({ tools: this.tools(context.access) });
      case 'tools/call':
        return this.callTool(params, context);
      case 'tasks/get':
      case 'tasks/cancel':
      case 'tasks/update': {
        return this.taskCall(method, params, context);
      }
      default:
        throw new McpError(-32601, 'Method not found');
    }
  }
  private tools(access?: JobAccess) {
    return [
      ...messageTools,
      ...(this.jobs ? agentJobTools : this.agentStatus && !access?.remote ? [agentStatusTool] : []),
      ...(access?.remote
        ? []
        : (this.http?.definitions().map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters,
          })) ?? [])),
    ].filter((tool) => allowedTool(tool.name, access));
  }
  private async taskCall(
    method: string,
    params: Record<string, unknown>,
    context: { sender: string; access?: JobAccess },
  ): Promise<Record<string, unknown>> {
    requireTasks(params);
    const id = params['taskId'];
    if (typeof id !== 'string') throw new McpError(-32602, 'taskId required');
    if (id.startsWith('task_') && this.jobs) {
      const owner = context.access?.owner ?? '';
      if (method === 'tasks/cancel') await this.jobs.cancel(id, owner);
      const result = await this.jobs.read(id, owner);
      return method === 'tasks/get' ? complete(jobState(result)) : complete();
    }
    const view = this.messages.get(id, context.sender);
    if (method === 'tasks/cancel') {
      this.messages.cancel(id, context.sender);
      return complete();
    }
    // Voice owns input. No client inputRequests are issued; unknown response keys are ignored.
    if (method === 'tasks/update') return complete();
    return complete(taskState(view));
  }
  private async callTool(
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<Record<string, unknown>> {
    if (context.access?.remote) return this.remoteTool(params, context);
    const sessionTaskStatus =
      params['name'] === 'agent_status' &&
      !this.jobs?.external(
        String((params['arguments'] as { task_id?: string } | undefined)?.task_id),
      );
    if (
      this.jobs &&
      !sessionTaskStatus &&
      agentJobTools.some((tool) => tool.name === params['name'])
    ) {
      return callJobTool(this.jobs, params, context);
    }
    const http = this.http;
    if (http?.definitions().some((tool) => tool.name === params['name']))
      return this.callHttp(http, params, context);
    if (params['name'] === 'agent_status' && this.agentStatus) {
      return this.statusResult(params['arguments'], context.sender);
    }
    return callMessageTool(this.messages, params, context);
  }
  private async callHttp(
    http: HttpMcpBridge,
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<Record<string, unknown>> {
    const result = await http.invoke({
      name: String(params['name']),
      arguments: (params['arguments'] ?? {}) as JsonValue,
      principal: context.sender,
      correlation: context.key || context.correlation || crypto.randomUUID(),
      signal: context.signal,
    });
    return complete({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      isError: (JSON.parse(result.text) as { status: string }).status !== 'succeeded',
    });
  }
  private remoteTool(
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<Record<string, unknown>> {
    if (!allowedTool(params['name'], context.access)) {
      if (params['name'] === 'agent_submit') throw new JobAccessError(403);
      throw new McpError(-32602, 'Unknown tool');
    }
    if (this.jobs && agentJobTools.some((tool) => tool.name === params['name']))
      return callJobTool(this.jobs, params, context);
    return callMessageTool(this.messages, params, context);
  }
  private async statusResult(args: unknown, principal: string): Promise<Record<string, unknown>> {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((key) => key !== 'task_id')
    )
      throw new McpError(-32602, 'task_id required');
    const id = (args as Record<string, unknown>)['task_id'];
    if (typeof id !== 'string') throw new McpError(-32602, 'task_id required');
    let result: AgentResult;
    try {
      result = await this.agentStatus!(parseId('task', id), principal);
    } catch {
      throw new JobAccessError(404);
    }
    result = { ...result, outputTruncated: result.outputTruncated ?? false };
    return complete({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false,
    });
  }
}

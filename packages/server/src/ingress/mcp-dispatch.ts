import { version as buildVersion } from '../version';
import type { CanvasGate } from './browser-preferences';
import { allowedMcpTool } from './access';
import { agentJobTools } from './generated/agent-job-tools';
import { mailboxTools } from './generated/mailbox-tools';
import { callMailboxTool, mailboxToolName, type AgentMailbox } from './mailbox-api';
import { callTurnTool } from './mcp-turn';
import {
  callJobTool,
  jobState,
  JobAccessError,
  requireCurrent,
  type AgentJobs,
  type McpAccess,
} from './mcp-jobs';
import { parseId } from '@ovh/core/contracts';
import { agentStatusTool } from './generated/agent-status';
import type { AgentResult, TaskId, HttpMcpBridge, JsonValue } from '@ovh/core/contracts';
import type { Messages } from '@ovh/core';
import { callMessageTool, messageTools } from './mcp-tools';
import { artifactToolName, callArtifactTool } from './mcp-artifacts';
import type { ClientArtifacts } from './artifact-client';
import { callFileTool, fileToolName } from './mcp-files';
import type { ClientFiles } from './file-client';
import type { ControlCall } from './call-api';
import { parseCallControlInput } from '@ovh/core';
import type { DecisionDesk } from './decision-api';
import { callDecisionTool, decisionToolName } from './mcp-decisions';
import { decisionTools } from './generated/decision-tools';
import type { CanvasDesk } from './canvas-api';
import { callCanvasTool } from './mcp-canvas';
import { canvasTools } from './generated/canvas-tools';
import type { DocumentDesk } from './document-api';
import { callDocumentTool, documentToolName } from './mcp-documents';
import { documentTools } from './generated/document-tools';
import { McpError, complete, requireTasks, taskState, tasksExtension } from './mcp-task';

interface ToolContext {
  sender: string;
  display?: string;
  backend?: string;
  key: string;
  signal: AbortSignal;
  correlation?: string;
  access: McpAccess;
  /** The JSON-RPC ID. The same request sent again carries the same one. */
  request?: string;
  /** The checked Host header of the request. */
  host?: string;
}

/**
 * The 2026-07-28 revision requires these on the discovery and tool list results. Both depend on
 * the credential and the settings, and OVH announces no change, so neither stays fresh.
 */
const cacheHints = { ttlMs: 0, cacheScope: 'private' };

/** What the runtime shares between conversations. */
export interface SharedTools {
  jobs?: AgentJobs;
  artifacts?: ClientArtifacts;
  files?: ClientFiles;
  controlCall?: ControlCall;
  mailbox?: AgentMailbox | undefined;
  canvas?: CanvasGate | undefined;
  canvasDesk?: CanvasDesk | undefined;
  decisions?: DecisionDesk | undefined;
  documents?: DocumentDesk | undefined;
  /** A refused tool call, for the diagnostics. */
  rejected?(tool: string, error: unknown): void;
}

export class McpDispatch {
  constructor(
    private readonly messages: Messages,
    private readonly agentStatus?: (id: TaskId, principal: string) => Promise<AgentResult>,
    private readonly http?: HttpMcpBridge,
    private readonly shared: SharedTools = {},
  ) {}
  private get jobs() {
    return this.shared.jobs;
  }
  async call(
    method: string,
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<Record<string, unknown>> {
    requireCurrent(context.access);
    switch (method) {
      case 'server/discover':
        return complete({
          ...cacheHints,
          supportedVersions: ['2026-07-28'],
          _meta: {
            'io.modelcontextprotocol/serverInfo': {
              name: 'open-voice-harness',
              version: buildVersion,
            },
          },
          capabilities: { tools: {}, ...tasksExtension },
        });
      case 'ping':
        return complete();
      case 'tools/list':
        return complete({ ...cacheHints, tools: this.tools(context.access) });
      case 'tools/call':
        return this.callTool(params, context).catch((error: unknown) => {
          this.noted(params, error);
          throw error;
        });
      case 'tasks/get':
      case 'tasks/cancel':
      case 'tasks/update': {
        return this.taskCall(method, params, context);
      }
      default:
        throw new McpError(-32601, 'Method not found');
    }
  }
  private noted(params: Record<string, unknown>, error: unknown): void {
    this.shared.rejected?.(String(params['name']), error);
  }
  private tools(access: McpAccess) {
    return [
      ...messageTools,
      ...(this.jobs ? agentJobTools : this.agentStatus && !access.remote ? [agentStatusTool] : []),
      ...(this.shared.mailbox ? mailboxTools : []),
      ...(this.shared.canvasDesk ? canvasTools : []),
      ...(this.shared.decisions ? decisionTools : []),
      ...(this.shared.documents ? documentTools : []),
      ...(access.loopback
        ? (this.http?.definitions().map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters,
          })) ?? [])
        : []),
    ].filter((tool) => allowedMcpTool(tool.name, access) && !this.canvasOff(tool.name));
  }
  private canvasOff(name: unknown) {
    return typeof name === 'string' ? this.shared.canvas?.refusal(name) : undefined;
  }
  private async taskCall(
    method: string,
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<Record<string, unknown>> {
    requireTasks(params);
    const id = params['taskId'];
    if (typeof id !== 'string') throw new McpError(-32602, 'taskId required');
    if (id.startsWith('task_') && this.jobs) {
      const { access } = context;
      if (method === 'tasks/cancel') await this.jobs.cancel(id, access);
      const result = await this.jobs.read(id, access);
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
    const off = this.canvasOff(params['name']);
    if (off)
      return complete({
        content: [{ type: 'text', text: JSON.stringify(off) }],
        structuredContent: off,
        isError: true,
      });
    if (!allowedMcpTool(params['name'], context.access)) {
      if (params['name'] === 'agent_submit') throw new JobAccessError(403);
      throw new McpError(-32602, 'Unknown tool');
    }
    const name = params['name'];
    if (name === 'agent_status' && this.backendStatus(params, context)) {
      const backend = context.backend;
      if (!backend || !this.agentStatus) throw new JobAccessError(404);
      return this.statusResult(params['arguments'], backend);
    }
    if (this.jobs && agentJobTools.some((tool) => tool.name === name))
      return callJobTool(this.jobs, params, {
        ...context,
        sender: context.display ?? context.sender,
      });
    const shared = this.callShared(name, params, context);
    if (shared) return shared;
    const http = this.http;
    if (context.access.loopback && http?.definitions().some((tool) => tool.name === name))
      return this.callHttp(http, params, context);
    return callMessageTool(this.messages, params, context);
  }
  /** A tool on a part that the conversations share. */
  private callShared(name: unknown, params: Record<string, unknown>, context: ToolContext) {
    if (artifactToolName(name)) return this.callArtifact(params, context);
    if (fileToolName(name)) return this.callFile(params, context);
    if (decisionToolName(name)) return this.callDecision(params, context);
    if (name === 'canvas') return this.callCanvas(params, context);
    if (documentToolName(name)) return this.callDocument(params, context);
    if (name === 'call_control') return this.controlCall(params);
    return this.callMailbox(name, params, context);
  }
  private callMailbox(name: unknown, params: Record<string, unknown>, context: ToolContext) {
    const { mailbox } = this.shared;
    const caller = context.access.mailbox;
    if (!mailbox || !caller) return;
    // Not in tools/list: only the session hooks of a package call it.
    if (name === 'agent_turn') return callTurnTool(mailbox, caller, params, context.request ?? '');
    if (mailboxToolName(name)) return callMailboxTool(mailbox, caller, params);
  }
  private controlCall(params: Record<string, unknown>) {
    if (!this.shared.controlCall) throw new McpError(-32602, 'Unknown tool');
    const { action } = parseCallControlInput(params['arguments']);
    const result = { accepted: this.shared.controlCall(action) };
    return complete({
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false,
    });
  }
  private callDocument(params: Record<string, unknown>, context: ToolContext) {
    if (!this.shared.documents) throw new McpError(-32602, 'Unknown tool');
    return callDocumentTool(this.shared.documents, params, this.author(context), (error) =>
      this.noted(params, error),
    );
  }
  private callArtifact(params: Record<string, unknown>, context: ToolContext) {
    if (!this.shared.artifacts) throw new McpError(-32602, 'Unknown tool');
    return callArtifactTool(this.shared.artifacts, params, {
      sender: { ...this.author(context), backend: context.backend },
      key: context.key,
    });
  }
  private callFile(params: Record<string, unknown>, context: ToolContext) {
    if (!this.shared.files) throw new McpError(-32602, 'Unknown tool');
    return callFileTool(this.shared.files, params, {
      sender: { ...this.author(context), backend: context.backend },
      key: context.key,
      host: context.host ?? '',
    });
  }
  private callDecision(params: Record<string, unknown>, context: ToolContext) {
    if (!this.shared.decisions) throw new McpError(-32602, 'Unknown tool');
    return callDecisionTool(this.shared.decisions, params, {
      author: this.author(context),
      signal: context.signal,
      valid: () => context.access.valid?.() !== false,
      rejected: (error) => this.noted(params, error),
    });
  }
  private callCanvas(params: Record<string, unknown>, context: ToolContext) {
    if (!this.shared.canvasDesk) throw new McpError(-32602, 'Unknown tool');
    return callCanvasTool(this.shared.canvasDesk, params, {
      author: this.author(context),
      key: context.key,
      rejected: (error) => this.noted(params, error),
    });
  }
  private author(context: ToolContext) {
    return {
      principal: context.sender,
      name: context.access.displayName ?? context.display ?? context.sender,
    };
  }
  private backendStatus(params: Record<string, unknown>, context: ToolContext): boolean {
    if (context.access.remote) return false;
    const id = (params['arguments'] as { task_id?: string } | undefined)?.task_id;
    return !this.jobs?.external(String(id));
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

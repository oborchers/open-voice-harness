import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import {
  CancelTaskResultV2Schema,
  GetTaskResultV2Schema,
} from '@modelcontextprotocol/ext-tasks/core/v2';
import type { JsonValue, McpObservation } from '@ovh/core/contracts';
import { authError, type CallScope } from './mcp-client-support';
import { transportErrors, type McpTaskPort } from './mcp-client-port';
import { mcpCallEvidence } from './mcp-observation';
import { correlation, jsonObject, withMeta } from './mcp-diagnostic-context';
import { JulyClient } from './mcp-july';
import type { McpCall } from './mcp-call';

type Note = Pick<McpObservation, 'reason' | 'delivery' | 'code' | 'errorClass'> &
  ReturnType<typeof correlation>;

export class McpTaskClient {
  /** What the last status check of a task reported. A check that repeats it is not recorded. */
  private readonly checked = new Map<string, string>();
  constructor(
    private readonly port: McpTaskPort,
    private readonly calls: McpCall,
  ) {}
  taskEndpoint(): string {
    const { transport, url, command, args } = this.port.source.config;
    return this.port.runtime.digest.hash(JSON.stringify([transport, url, command, args]));
  }
  taskAccount(): string | undefined {
    this.port.syncGrant();
    const { env_vars, bearer_token_env_var } = this.port.source.config;
    const names = bearer_token_env_var ? [bearer_token_env_var] : [...(env_vars ?? [])];
    const environment = this.port.runtime.environment(names);
    const grant = this.port.oauth?.taskAccount();
    if (this.port.oauth && grant === undefined) return;
    if (bearer_token_env_var && !environment[bearer_token_env_var]) return;
    return this.port.runtime.digest.hash(
      JSON.stringify([
        this.taskEndpoint(),
        grant,
        names.sort().map((name) => [name, environment[name]]),
      ]),
    );
  }
  private async taskRequest(
    method: string,
    params: Record<string, JsonValue>,
    signal: AbortSignal,
    scope?: CallScope,
    held?: Note[],
  ) {
    const attempt = this.calls.attempt(scope);
    const evidence = correlation(method as 'tasks/get', scope?.callId, attempt);
    const note = (fields: Pick<McpObservation, 'reason' | 'delivery' | 'code' | 'errorClass'>) => {
      if (!attempt) return;
      if (held) held.push({ ...fields, ...evidence });
      else this.port.observation('task', { ...fields, ...evidence });
    };
    let dispatched = false;
    let used: Client | undefined;
    try {
      if (this.port.status === 'needs auth' && this.taskAccount() !== undefined) {
        const previousState = this.port.status;
        this.port.status = 'idle';
        this.port.observation('authorization', { reason: 'grant_changed' }, previousState);
        this.port.retryAt = 0;
      }
      const reply = await this.port.read((client, options) => {
        if (!(client instanceof JulyClient) || !client.supportsTasks)
          throw new McpError(ErrorCode.MethodNotFound, 'MCP Tasks unavailable');
        dispatched = true;
        used = client;
        note({ reason: 'dispatch_started', delivery: 'unknown' });
        return client.taskRequest(
          method,
          withMeta<Record<string, JsonValue>>(params, jsonObject(params['_meta']), attempt?.meta),
          options,
        );
      }, signal);
      note({ reason: 'response_received', delivery: 'responded' });
      return { status: 'ok' as const, reply };
    } catch (error) {
      note({
        ...mcpCallEvidence(error, signal, !!used && this.port.expired.has(used)),
        delivery: dispatched ? 'unknown' : 'not_sent',
      });
      signal.throwIfAborted();
      if (authError(error) || this.port.status === 'needs auth')
        return { status: 'needs auth' as const };
      if (error instanceof McpError && !transportErrors.has(error.code))
        return {
          status: 'rejected' as const,
          code: error.code,
          message: error.message.replace(`MCP error ${error.code}: `, ''),
        };
      return { status: 'unavailable' as const };
    }
  }
  async repeatTask(
    name: string,
    input: JsonValue,
    signal: AbortSignal,
    callId: string,
    conversationId?: string,
  ) {
    const key = this.port.source.config.idempotency_keys?.[name];
    const value = key && jsonObject(input)?.[key];
    if (typeof value !== 'string' || !value.trim()) return { status: 'invalid' as const };
    const params = this.calls.toolParams(name, input);
    const scope = { callId, conversationId };
    const response = await this.taskRequest('tools/call', params, signal, scope);
    return response.status === 'ok'
      ? { ...response, reply: this.port.redact(response.reply) }
      : response;
  }
  async getTask(taskId: string, signal: AbortSignal, scope?: CallScope) {
    const held: Note[] = [];
    let found = 'aborted';
    try {
      const response = await this.status(taskId, signal, scope, held);
      found = response.status === 'ok' ? response.task.status : response.status;
      return response;
    } finally {
      this.record(taskId, found, held);
    }
  }
  private async status(taskId: string, signal: AbortSignal, scope?: CallScope, held?: Note[]) {
    const response = await this.taskRequest('tasks/get', { taskId }, signal, scope, held);
    if (response.status !== 'ok') return response;
    const parsed = GetTaskResultV2Schema.safeParse(response.reply);
    if (!parsed.success || parsed.data.taskId !== taskId) return { status: 'invalid' as const };
    return { status: 'ok' as const, task: parsed.data };
  }
  private record(taskId: string, found: string, held: readonly Note[]): void {
    const last = held.at(-1);
    const key = [found, last?.reason, last?.code].join(':');
    if (this.checked.get(taskId) === key) return;
    if (['completed', 'failed', 'cancelled'].includes(found)) this.checked.delete(taskId);
    else this.checked.set(taskId, key);
    for (const fields of held) this.port.observation('task', fields);
  }
  async cancelTask(taskId: string, signal: AbortSignal, scope?: CallScope) {
    const response = await this.taskRequest('tasks/cancel', { taskId }, signal, scope);
    if (response.status !== 'ok') return response.status;
    return CancelTaskResultV2Schema.safeParse(response.reply).success ? 'ok' : 'invalid';
  }
}

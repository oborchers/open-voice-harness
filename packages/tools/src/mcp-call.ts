import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import type { JsonValue, UserTranscriptProof } from '@ovh/core/contracts';
import {
  authError,
  failureReason,
  handOff,
  McpSessionRejected,
  type CallScope,
  type DispatchOptions,
} from './mcp-client-support';
import { transportErrors, type McpCallPort } from './mcp-client-port';
import { mcpCallFailure } from './mcp-observation';
import {
  DiagnosticContext,
  correlation,
  withMeta,
  type DiagnosticAttempt,
} from './mcp-diagnostic-context';
import { JulyClient } from './mcp-july';

export class McpCall {
  private readonly diagnostics = new DiagnosticContext();
  constructor(
    private readonly port: McpCallPort,
    private readonly taskAccount: () => string | undefined,
  ) {}
  async call(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: DispatchOptions,
  ): Promise<JsonValue> {
    let client: Client | undefined;
    let dispatched = false;
    const attempt = this.attempt(options);
    const tied = correlation('tools/call', options?.callId, attempt);
    try {
      client = await this.port.connect(signal);
      signal?.throwIfAborted();
      const result = await this.dispatch(client, name, input, signal, {
        ...options,
        attempt,
        dispatched: () => {
          dispatched = true;
          this.port.observation('call', {
            reason: 'dispatch_started',
            delivery: 'unknown',
            ...tied,
          });
        },
      });
      this.port.observation('call', {
        reason: 'response_received',
        delivery: 'responded',
        ...tied,
      });
      return this.port.redact(result);
    } catch (error) {
      const { rejected, ...evidence } = mcpCallFailure(
        error,
        signal,
        !!client && this.port.expired.has(client),
        dispatched,
      );
      this.port.observation('call', { ...evidence, ...tied });
      signal?.throwIfAborted();
      if (rejected) throw new McpSessionRejected();
      if (!client) return { status: this.port.status, delivery: 'not_sent' };
      if (error instanceof McpError && !transportErrors.has(error.code))
        return this.port.redact({ status: 'failed', reason: error.message });
      if (this.port.client === client && authError(error))
        this.port.failure(error, 'authorization');
      if (this.port.status === 'needs auth') return { status: this.port.status };
      return {
        status: 'unknown',
        reason: this.port.expired.has(client) ? 'session_expired' : failureReason(error),
      };
    }
  }
  notSent(callId?: string): void {
    this.port.observation('call', {
      reason: 'not_sent',
      delivery: 'not_sent',
      ...(callId ? { callId } : {}),
    });
  }
  get transcriptProofEnabled(): boolean {
    return this.port.source.config.transcript_proof === true;
  }
  attempt(scope?: CallScope): DiagnosticAttempt | undefined {
    if (this.port.source.config.diagnostic_context !== true || !scope?.callId) return undefined;
    return this.diagnostics.attempt(scope.callId, scope.conversationId, scope.attachments?.());
  }
  toolParams(
    name: string,
    input: JsonValue,
    proof?: UserTranscriptProof,
    attempt?: DiagnosticAttempt,
  ) {
    const proven = this.transcriptProofEnabled ? proof : undefined;
    if (proven) this.port.runtime.recordTranscriptProof?.(proven);
    return withMeta(
      { name, arguments: input as Record<string, JsonValue> },
      proven && { 'ovh/userTranscript': proven },
      attempt?.meta,
    );
  }
  private dispatch(
    client: Client,
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: DispatchOptions,
  ) {
    const july = client instanceof JulyClient && client.supportsTasks ? client : undefined;
    const account = options?.dispatching && this.taskAccount();
    const args = options?.dispatching?.(!!july, account) ?? input;
    const params = this.toolParams(name, args, options?.userTranscript, options?.attempt);
    return handOff(options, signal, () =>
      july && account
        ? july.taskRequest('tools/call', params, this.port.options(signal))
        : client.callTool(params, undefined, this.port.options(signal)),
    );
  }
}

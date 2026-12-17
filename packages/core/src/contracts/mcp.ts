import type { JsonValue, McpObservation, ToolCallData, UserTranscriptProof } from './generated';
import type { Digest, Scheduler } from './ports';

export const mcpGrantLockTimeoutMessage =
  'Timed out waiting for the OAuth grant lock. Retry when the other OAuth operation finishes.';

export const transcriptVerificationLimit = 64;

export type PendingTranscriptProof = Omit<UserTranscriptProof, 'callId'>;

/** Host services used by the SDK adapter. Grants never enter source configuration. */
export interface McpRuntime {
  cwd: string;
  digest: Digest;
  scheduler: Scheduler;
  now(): number;
  nonce(): string;
  observe?(event: McpObservation): void;
  stderr?(source: string, text: string): void;
  recordTranscriptProof?(proof: UserTranscriptProof): void;
  environment(names: string[]): { [name: string]: string };
  readGrant(server: string): JsonValue | undefined;
  writeGrant(server: string, value: JsonValue): void;
  withGrantLock<T>(
    server: string,
    signal: AbortSignal,
    work: () => Promise<T>,
    waitMs?: number,
  ): Promise<T>;
  callback(
    redirect: string,
    receive: (code: string, state: string) => Promise<boolean>,
    server: string,
  ): { url: string; close(): void };
  fetch(
    this: void,
    input: string | URL,
    init?: RequestInit,
    limits?: { timeoutMs?: number; maxBytes: number },
  ): Promise<Response>;
}

/** The readable form has exactly one double-underscore separator. */
export function plainMcpServer(name: string): string | undefined {
  if (/[^a-zA-Z0-9_-]/.test(name)) return;
  const [server, tool, ...extra] = name.split('__');
  if (server && tool && !tool.startsWith('_') && extra.length === 0) return server;
}

export type RemoteMcpTask = NonNullable<ToolCallData['remoteTask']>;
export type McpTaskTarget = Pick<RemoteMcpTask, 'server' | 'endpoint' | 'account' | 'tool'>;

export interface McpTaskReceipt {
  taskId: string;
  createdAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number | undefined;
}

export interface McpTaskPort {
  prepare(callId: string, target: McpTaskTarget, input: JsonValue): void;
  accept(callId: string, target: McpTaskTarget, receipt: McpTaskReceipt): string;
  settleDispatch(callId: string, retry: boolean): void;
  list(offset: number): JsonValue;
  detail(callId: string, offset: number): JsonValue;
  cancel(callId: string): Promise<JsonValue>;
  result(callId: string, offset: number): JsonValue | undefined;
  resultSource(callId: string): string | undefined;
}

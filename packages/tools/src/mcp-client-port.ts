import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import type { JsonValue, McpObservation, McpRuntime, McpSource } from '@ovh/core/contracts';
import type { McpOAuth } from './mcp-oauth';

export const transportErrors = new Set<number>([
  ErrorCode.ConnectionClosed,
  ErrorCode.RequestTimeout,
]);

export interface McpObservationPort {
  observation(
    this: void,
    phase: McpObservation['phase'],
    evidence: Omit<McpObservation, 'server' | 'transport' | 'previousState' | 'state' | 'phase'>,
    previousState?: string,
  ): void;
}
export interface McpReadPort extends McpObservationPort {
  readonly connecting: Promise<Client> | undefined;
  syncGrant(): void;
  read<T>(
    work: (client: Client, options: RequestOptions) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  readonly status: string;
  unreachable(): JsonValue | undefined;
  redact(value: unknown): JsonValue;
}
export interface McpCallPort extends McpObservationPort {
  readonly source: McpSource;
  readonly runtime: McpRuntime;
  readonly client: Client | undefined;
  readonly expired: WeakSet<Client>;
  readonly status: string;
  connect(signal?: AbortSignal): Promise<Client>;
  lost(): void;
  reached(): void;
  unreachable(): JsonValue | undefined;
  options(signal?: AbortSignal): RequestOptions;
  failure(error: unknown, phase?: McpObservation['phase']): void;
  redact(value: unknown): JsonValue;
}
export interface McpTaskPort extends McpReadPort {
  readonly source: McpSource;
  readonly runtime: McpRuntime;
  readonly oauth: McpOAuth | undefined;
  readonly expired: WeakSet<Client>;
  status: string;
  set retryAt(value: number);
  redact(value: unknown): JsonValue;
}

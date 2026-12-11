import type { JsonValue } from './generated';
import type { Digest, Scheduler } from './ports';

/** Host services used by the SDK adapter. Grants never enter source configuration. */
export interface McpRuntime {
  cwd: string;
  digest: Digest;
  scheduler: Scheduler;
  now(): number;
  nonce(): string;
  environment(names: string[]): { [name: string]: string };
  readGrant(server: string): JsonValue | undefined;
  writeGrant(server: string, value: JsonValue): void;
  callback(
    redirect: string,
    receive: (code: string, state: string) => Promise<boolean>,
  ): { url: string; close(): void };
  fetch(
    this: void,
    input: string | URL,
    init?: RequestInit,
    limits?: { timeoutMs: number; maxBytes: number },
  ): Promise<Response>;
}

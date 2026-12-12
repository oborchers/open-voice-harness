import type { AgentChannel, JsonValue, Scheduler } from '@ovh/core/contracts';

export function object(value: unknown): { [key: string]: JsonValue } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as { [key: string]: JsonValue };
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export class AcpRemoteError extends Error {
  constructor(value: JsonValue) {
    super('ACP request failed: ' + JSON.stringify(value));
    this.code = object(value)['code'];
  }
  readonly code: JsonValue | undefined;
}
export class AgentRpc {
  private channel: AgentChannel | undefined;
  private next = 0;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: JsonValue) => void;
      reject: (error: Error) => void;
      cancel: () => void;
      observe?: (value: JsonValue) => void;
    }
  >();
  constructor(
    private readonly incoming: (method: string, params: JsonValue, id?: JsonValue) => void,
    private readonly scheduler: Scheduler,
  ) {}
  connect(channel: AgentChannel): void {
    this.channel = channel;
  }
  request(
    method: string,
    params: JsonValue,
    timeoutMs = 30_000,
    observe?: (value: JsonValue) => void,
  ): Promise<JsonValue> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const cancel =
        timeoutMs > 0
          ? this.scheduler.after(timeoutMs, () => {
              this.pending.delete(id);
              reject(new Error('ACP request timed out'));
            })
          : () => {};
      this.pending.set(id, { resolve, reject, cancel, ...(observe ? { observe } : {}) });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        cancel();
        reject(error instanceof Error ? error : new Error('RPC failed'));
      }
    });
  }
  notify(method: string, params: JsonValue): void {
    this.send({ jsonrpc: '2.0', method, params });
  }
  reply(id: JsonValue, result: JsonValue): void {
    this.send({ jsonrpc: '2.0', id, result });
  }
  unsupported(id: JsonValue): void {
    this.send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Unsupported client method' },
    });
  }
  receive(line: string): void {
    const value = object(JSON.parse(line));
    if (typeof value['method'] === 'string') {
      this.incoming(value['method'], value['params'] ?? {}, value['id']);
      return;
    }
    if (typeof value['id'] !== 'number') return;
    const pending = this.pending.get(value['id']);
    if (!pending) return;
    this.pending.delete(value['id']);
    pending.cancel();
    if (value['error']) pending.reject(new AcpRemoteError(value['error']));
    else {
      const result = value['result'] ?? null;
      pending.resolve(result);
      pending.observe?.(result);
    }
  }
  private send(value: JsonValue): void {
    if (!this.channel) throw new Error('ACP disconnected');
    this.channel.send(JSON.stringify(value));
  }
  close(): void {
    const channel = this.channel;
    this.channel = undefined;
    for (const pending of this.pending.values()) {
      pending.cancel();
      pending.reject(new Error('ACP disconnected'));
    }
    this.pending.clear();
    channel?.close();
  }
}

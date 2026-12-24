import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import type {
  AudioWelcome,
  Call,
  Record as StateRecord,
  Snapshot,
  Event,
  PendingInput,
  CompactionSummary,
} from '@ovh/core/contracts';
import { answerOffers } from '../fixtures/voice-offer';

export interface RecoveryState {
  conversation: {
    memory: { through: number; summary?: CompactionSummary };
    pending: { sequence: number; role: string; text: string }[];
  };
  snapshot: Snapshot;
  calls: Call[];
  records: StateRecord[];
  events: Event[];
  requests: Record<string, unknown>[];
  inputs: PendingInput[];
}
export async function recoveryProcess(
  options: { home: string; cwd: string; port: number },
  execution: { entry?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const child = spawn(
    process.execPath,
    [
      ...(process.env['OVH_RECOVERY_MUTATION']
        ? ['--preload', resolve('tests/fixtures/recovery-mutants.ts')]
        : []),
      resolve(execution.entry ?? 'tests/integration/recovery-runtime.ts'),
      JSON.stringify(options),
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(execution.env ? { env: execution.env, cwd: options.cwd } : {}),
    },
  );
  let sequence = 0;
  let stderr = '';
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const queued = new Map<string, unknown[]>();
  const waiting = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }[]
  >();
  child.stderr.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const message = JSON.parse(line) as {
      id?: number;
      result?: unknown;
      error?: string;
      event?: string;
      value?: unknown;
    };
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error));
      else waiter?.resolve(message.result);
    } else if (message.event) {
      const waiter = waiting.get(message.event)?.shift();
      if (waiter) waiter.resolve(message.value);
      else queued.set(message.event, [...(queued.get(message.event) ?? []), message.value]);
    }
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolveExit) => {
    child.on('exit', (code, signal) => {
      const error = new Error(`Recovery child exited (${code}, ${signal}): ${stderr}`);
      pending.forEach((value) => value.reject(error));
      waiting.forEach((values) => values.forEach((value) => value.reject(error)));
      resolveExit({ code, signal });
    });
  });
  function wait<T>(event: string): Promise<T> {
    const values = queued.get(event);
    if (values?.length) return Promise.resolve(values.shift() as T);
    return new Promise<T>((resolveWait, reject) => {
      waiting.set(event, [
        ...(waiting.get(event) ?? []),
        { resolve: (value) => resolveWait(value as T), reject },
      ]);
    });
  }
  async function kill() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    const result = await exited;
    lines.close();
    return result;
  }
  try {
    const { url } = await wait<{ url: string }>('ready');
    return {
      url,
      wait,
      kill,
      command<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
        return new Promise<T>((resolveCommand, reject) => {
          const id = ++sequence;
          pending.set(id, { resolve: (value) => resolveCommand(value as T), reject });
          child.stdin.write(JSON.stringify({ id, op, args }) + '\n');
        });
      },
    };
  } catch (error) {
    await kill();
    throw error;
  }
}
export type RecoveryProcess = Awaited<ReturnType<typeof recoveryProcess>>;
export function recoveryBrowser(url: string) {
  const ws = new WebSocket(url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
  answerOffers(ws);
  const queued: Record<string, unknown>[] = [];
  const waiting: ((value: Record<string, unknown>) => void)[] = [];
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;
    const value = JSON.parse(data) as Record<string, unknown>;
    const waiter = waiting.shift();
    if (waiter) waiter(value);
    else queued.push(value);
  };
  const opened = new Promise<void>((resolveOpen, reject) => {
    ws.onopen = () => resolveOpen();
    ws.onerror = () => reject(new Error('Recovery browser failed'));
  });
  const closed = new Promise<void>((resolveClose) => {
    ws.onclose = () => resolveClose();
  });
  const next = () =>
    queued.length
      ? Promise.resolve(queued.shift()!)
      : new Promise<Record<string, unknown>>((resolveNext) => waiting.push(resolveNext));
  async function until(type: string, power?: string) {
    for (;;) {
      const value = await next();
      if (value['type'] === type && (power === undefined || value['power'] === power)) return value;
    }
  }
  return {
    ws,
    closed,
    until,
    async hello(resumeToken?: string, resumeOnly = false) {
      await opened;
      ws.send(
        JSON.stringify({
          type: 'hello',
          version: 1,
          ...(resumeToken ? { resumeToken } : {}),
          capabilities: resumeOnly ? ['rtc', 'resume-only'] : ['rtc'],
        }),
      );
      const welcome = await until('welcome');
      await until('ready');
      return welcome as unknown as AudioWelcome;
    },
  };
}
export async function invoke(child: RecoveryProcess, id: string, name: string, input: unknown) {
  const result = child.wait<{ item: { output: string } }>('result:' + id);
  await child.command('call', { id, name, input });
  const output = JSON.parse((await result).item.output) as { external: { text: string } };
  return JSON.parse(output.external.text) as { status: string; result: unknown };
}

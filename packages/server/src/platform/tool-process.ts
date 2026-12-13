import { CommandOutput } from './tool-output';
import { spawn } from 'node:child_process';
import type { HookCommand, JsonValue } from '@ovh/core/contracts';

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  outputFiles?: { stdout?: string; stderr?: string };
  outputBytes?: { stdout: number; stderr: number };
  outputNotice?: string;
}
export function commandEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR'].flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    /* Already exited. */
  }
}
/** Own a process group, including grandchildren, without inheriting server credentials. */
export class ToolProcesses {
  private readonly running = new Map<() => void, AbortSignal | undefined>();
  constructor(
    private readonly cwd: string,
    private readonly bytes: number,
    private readonly outputRoot?: string,
  ) {}
  run(
    argv: string[],
    input: string,
    timeout: number,
    signal?: AbortSignal,
    saveOutput = false,
  ): Promise<CommandResult> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = spawn(argv[0]!, argv.slice(1), {
        cwd: this.cwd,
        env: commandEnvironment(),
        detached: true,
        stdio: 'pipe',
      });
      const output = new CommandOutput(this.bytes, saveOutput ? this.outputRoot : undefined);
      let timedOut = false;
      const collect = (key: 'stdout' | 'stderr', data: Buffer) => {
        try {
          output.collect(key, data);
        } catch {
          stop();
          finish();
          reject(new Error('Command output could not be saved'));
        }
      };
      child.stdout.on('data', (data: Buffer) => collect('stdout', data));
      child.stderr.on('data', (data: Buffer) => collect('stderr', data));
      child.stdin.on('error', () => {
        /* Child may close stdin early. */
      });
      let escalation: Promise<void> | undefined;
      const stop = () => {
        const pid = child.pid;
        if (!pid || escalation) return;
        signalGroup(pid, 'SIGTERM');
        escalation = Bun.sleep(100).then(() => signalGroup(pid, 'SIGKILL'));
      };
      this.running.set(stop, signal);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeout);
      const finish = () => {
        clearTimeout(timer);
        this.running.delete(stop);
        signal?.removeEventListener('abort', stop);
        // Descendants started by an app opener must not hold the result pipes open.
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
        output.close();
      };
      child.once('error', () => {
        finish();
        reject(new Error('Command could not start'));
      });
      let exitHandled = false;
      const exited = (code: number | null) => {
        if (exitHandled) return;
        exitHandled = true;
        clearTimeout(timer);
        let settled = false;
        const complete = () => {
          if (settled) return;
          settled = true;
          clearTimeout(drainLimit);
          finish();
          // A leader can exit and close its pipes while a descendant still ignores TERM.
          resolve(
            Promise.resolve(escalation).then(() => ({
              exitCode: code ?? -1,
              timedOut,
              ...output.result(),
            })),
          );
        };
        // Drain final stdout, but never wait indefinitely for an app's inherited pipes.
        const drainLimit = setTimeout(complete, escalation ? 150 : 50);
        child.once('close', complete);
      };
      child.once('exit', exited);
      // Install terminal listeners before input can make a short-lived child exit.
      child.stdin.end(input);
      // Bun can reap a fast child before spawn returns and before listeners exist.
      if (typeof child.exitCode === 'number' || child.signalCode) exited(child.exitCode);
    });
  }
  stop(all = false): void {
    this.running.forEach((signal, stop) => {
      if (all || !signal) stop();
    });
  }
}
function hookReason(output: string): string {
  const value: unknown = output.trim() ? JSON.parse(output) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid hook output');
  const reason = 'reason' in value ? value.reason : '';
  if (typeof reason !== 'string' || Object.keys(value).some((key) => key !== 'reason'))
    throw new Error('Invalid hook output');
  return reason;
}
export async function preTool(
  hooks: HookCommand[],
  processes: Pick<ToolProcesses, 'run'>,
  call: JsonValue,
  observe: (source: string, value: JsonValue) => void = () => {},
  signal?: AbortSignal,
): Promise<{ allowed: boolean; reason: string; source: string }> {
  for (const hook of hooks) {
    const source = `hook:${hook.command}`;
    try {
      const result = await processes.run(
        [hook.command, ...(hook.args ?? [])],
        JSON.stringify(call),
        10000,
        signal,
      );
      observe(source, { ...result });
      const reason = hookReason(result.stdout);
      if (result.timedOut || result.truncated || result.exitCode !== 0)
        return { allowed: false, reason: reason || 'Hook denied or failed', source };
    } catch {
      observe(source, { error: 'Hook failed' });
      return { allowed: false, reason: 'Hook failed', source };
    }
  }
  return { allowed: true, reason: '', source: 'hook:pre_tool' };
}

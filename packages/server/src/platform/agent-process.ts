import { spawn } from 'cross-spawn';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { commandEnvironment } from './tool-process';
import { agentRedaction } from './agent-redaction';
import type {
  AgentChannel,
  AgentChannelEvents,
  AgentLaunch,
  AgentProcess,
} from '@ovh/core/contracts';

export type AgentLaunchEnvironment = (
  launch: AgentLaunch,
  env: NodeJS.ProcessEnv,
  inherited: Readonly<NodeJS.ProcessEnv>,
  sources: { readRule(path: string): string; skillPath(path: string): string },
) => NodeJS.ProcessEnv;

type Report = (
  pid: number,
  event: 'started' | 'closed',
  detail: {
    stderr: string;
    exitCode?: number | null | undefined;
    signal?: string | null | undefined;
  },
) => void;
/**
 * The values of the variables that only this process gets, read just before it starts.
 * Undefined when the launch has none.
 */
export type AgentSecrets = (
  launch: AgentLaunch,
) => Promise<Readonly<Record<string, string>>> | undefined;

/** Launch policy stays separate from ACP. Native credentials stay in their CLI store. */
export class AgentProcesses implements AgentProcess {
  private readonly children = new Map<ChildProcessWithoutNullStreams, () => void>();
  private closed = false;
  constructor(
    private readonly launchEnvironment: AgentLaunchEnvironment,
    private readonly options: { limit?: number; onProcess?: Report; secrets?: AgentSecrets } = {},
  ) {}
  open(launch: AgentLaunch, events: AgentChannelEvents): Promise<AgentChannel> {
    if (this.full()) return Promise.reject(new Error('Agent process limit reached'));
    const pending = this.options.secrets?.(launch);
    if (!pending) return this.start(launch, events, {});
    return pending.then((values) => {
      // Reading a key takes a moment: the caller or a full house may have moved on.
      if (events.abandoned?.()) throw new Error('Agent start abandoned');
      if (this.full()) throw new Error('Agent process limit reached');
      return this.start(launch, events, values);
    });
  }
  private full(): boolean {
    const limit = this.options.limit ?? 4;
    return this.closed || (limit > 0 && this.children.size >= limit);
  }
  private start(
    launch: AgentLaunch,
    events: AgentChannelEvents,
    secrets: Readonly<Record<string, string>>,
  ): Promise<AgentChannel> {
    const cwd = realpathSync(launch.cwd);
    if (launch.configuredCwd !== undefined && cwd !== launch.cwd)
      return Promise.reject(new Error('The task working folder has changed'));
    if (launch.sessionCwd !== undefined && realpathSync(launch.sessionCwd) !== cwd)
      return Promise.reject(
        new Error('The task session folder no longer resolves to the working folder'),
      );
    const configured = launch.configuredCwd ?? cwd;
    const sourcesCwd = existsSync(configured) ? realpathSync(configured) : configured;
    const command =
      launch.configuredCwd && (launch.command.includes('/') || launch.command.includes(sep))
        ? resolve(sourcesCwd, launch.command)
        : launch.command;
    const child = spawn(command, launch.args, {
      cwd,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...this.launchEnvironment({ ...launch, cwd }, commandEnvironment(), process.env, {
          readRule: (path) => readFileSync(resolve(sourcesCwd, path), 'utf8'),
          skillPath: (path) => realpathSync(resolve(sourcesCwd, path)),
        }),
        ...secrets,
      },
    });
    const redact = agentRedaction(Object.values(secrets));
    const lifecycle = channel(child, { events, redact }, (pid, event, stderr) => {
      if (event === 'closed') this.children.delete(child);
      this.options.onProcess?.(pid, event, stderr);
    });
    this.children.set(child, lifecycle.close);
    return lifecycle.ready.catch((error: unknown) => {
      this.children.delete(child);
      throw error;
    });
  }
  close(): void {
    this.closed = true;
    for (const close of this.children.values()) close();
  }
}
function channel(
  child: ChildProcessWithoutNullStreams,
  { events, redact }: { events: AgentChannelEvents; redact: ReturnType<typeof agentRedaction> },
  report: Report,
) {
  let markClosed: () => void = () => {};
  const closed = new Promise<void>((resolveClosed) => {
    markClosed = resolveClosed;
  });
  let stderr = '',
    ended = false,
    closing = false;
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          env: commandEnvironment(),
        });
        killer.on('error', () => child.kill());
      } else process.kill(-child.pid, name);
    } catch {
      /* Process group already gone. */
    }
  };
  const close = () => {
    if (closing) return;
    closing = true;
    child.stdin.end();
    signal('SIGTERM');
    const timer = setTimeout(() => signal('SIGKILL'), 1000);
    timer.unref();
  };
  const lost = (exitCode?: number | null, signal?: string | null) => {
    if (ended) return;
    ended = true;
    markClosed();
    close();
    if (child.pid) report(child.pid, 'closed', { stderr, exitCode, signal });
    events.lost();
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (data: string) => {
    // Redact before cutting: a value split over two chunks is whole again here.
    stderr = redact.text(stderr + data).slice(-8192);
  });
  const redacted: AgentChannelEvents = {
    line: (line) => events.line(redact.line(line)),
    lost: () => events.lost(),
  };
  frameLines(child, redacted, close);
  child.stdin.on('error', close);
  child.on('exit', close);
  child.on('close', lost);
  const ready = new Promise<AgentChannel>((resolveOpen, reject) => {
    child.once('error', (error) => {
      lost();
      reject(error);
    });
    child.once('spawn', () => {
      report(child.pid!, 'started', { stderr: '' });
      resolveOpen({
        closed,
        send: (line) => {
          if (ended || closing) throw new Error('Agent stdin unavailable');
          child.stdin.write(line + '\n');
        },
        close,
      });
    });
  });
  return { ready, close };
}
/** One protocol line. Tool results with images arrive as base64 inside a single line. */
const maxLine = 64 * 1048576;

function frameLines(
  child: ChildProcessWithoutNullStreams,
  events: AgentChannelEvents,
  close: () => void,
): void {
  // Chunks of the unfinished line. Only new data is searched, so long lines stay linear.
  let parts: string[] = [];
  let size = 0;
  let failed = false;
  child.stdout.on('data', (data: string) => {
    if (failed) return;
    let start = 0;
    for (let end = data.indexOf('\n'); end >= 0; end = data.indexOf('\n', start)) {
      if (size + end - start > maxLine) break;
      const line = parts.join('') + data.slice(start, end);
      parts = [];
      size = 0;
      start = end + 1;
      if (line.trim()) events.line(line);
    }
    const rest = data.slice(start);
    if (rest) parts.push(rest);
    size += rest.length;
    if (size > maxLine) {
      failed = true;
      parts = [];
      events.lost();
      close();
    }
  });
}

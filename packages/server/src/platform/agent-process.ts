import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { commandEnvironment } from './tool-process';
import type {
  AgentChannel,
  AgentChannelEvents,
  AgentLaunch,
  AgentProcess,
} from '@ovh/core/contracts';

type Report = (pid: number, event: 'started' | 'closed', stderr: string) => void;
/** Codex ACP config is process-local; existing credentials remain in the CLI's store. */
export class AgentProcesses implements AgentProcess {
  private readonly children = new Map<ChildProcessWithoutNullStreams, () => void>();
  private closed = false;
  constructor(private readonly options: { limit?: number; onProcess?: Report } = {}) {}
  open(launch: AgentLaunch, events: AgentChannelEvents): Promise<AgentChannel> {
    if (this.closed || this.children.size >= (this.options.limit ?? 2))
      return Promise.reject(new Error('Agent process limit reached'));
    const cwd = realpathSync(launch.cwd);
    const child = spawn(launch.command, launch.args, {
      cwd,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: agentEnvironment(launch, cwd),
    });
    const lifecycle = channel(
      child,
      {
        ...events,
        lost: () => {
          this.children.delete(child);
          events.lost();
        },
      },
      (pid, event, stderr) => {
        if (event === 'closed') this.children.delete(child);
        this.options.onProcess?.(pid, event, stderr);
      },
    );
    this.children.set(child, lifecycle.close);
    return lifecycle.ready;
  }
  close(): void {
    this.closed = true;
    for (const close of this.children.values()) close();
  }
}
function channel(
  child: ChildProcessWithoutNullStreams,
  events: AgentChannelEvents,
  report: Report,
) {
  let stderr = '',
    ended = false,
    closing = false;
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, name);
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
  const lost = () => {
    if (ended) return;
    ended = true;
    close();
    if (child.pid) report(child.pid, 'closed', stderr);
    events.lost();
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (data: string) => {
    stderr = (stderr + data).slice(-8192);
  });
  frameLines(child, events, close);
  child.stdin.on('error', close);
  child.on('exit', lost);
  const ready = new Promise<AgentChannel>((resolveOpen, reject) => {
    child.once('error', (error) => {
      lost();
      reject(error);
    });
    child.once('spawn', () => {
      report(child.pid!, 'started', '');
      resolveOpen({
        send: (line) => {
          if (ended || closing || !child.stdin.write(line + '\n'))
            throw new Error('Agent stdin unavailable');
        },
        close,
      });
    });
  });
  return { ready, close };
}
function frameLines(
  child: ChildProcessWithoutNullStreams,
  events: AgentChannelEvents,
  close: () => void,
): void {
  let buffer = '';
  let failed = false;
  child.stdout.on('data', (data: string) => {
    if (failed) return;
    buffer += data;
    if (buffer.length > 4_194_304) {
      failed = true;
      events.lost();
      close();
      return;
    }
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) events.line(line);
      newline = buffer.indexOf('\n');
    }
  });
}
function launchConfig(launch: AgentLaunch, cwd: string): object {
  const developer_instructions =
    launch.ruleText ??
    launch.rules.map((path) => readFileSync(resolve(cwd, path), 'utf8')).join('\n\n');
  return {
    developer_instructions,
    skills: {
      config: launch.skills.map((path) => ({
        path: realpathSync(resolve(cwd, path)),
        enabled: true,
      })),
    },
  };
}

function agentEnvironment(launch: AgentLaunch, cwd: string): NodeJS.ProcessEnv {
  const env = commandEnvironment();
  for (const key of [
    'CODEX_HOME',
    'CODEX_PATH',
    'USER',
    'LOGNAME',
    'SHELL',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env['CODEX_CONFIG'] = JSON.stringify(launchConfig(launch, cwd));
  return env;
}

import { spawn } from 'cross-spawn';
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
/** Launch policy stays separate from ACP. Native credentials stay in their CLI store. */
export class AgentProcesses implements AgentProcess {
  private readonly children = new Map<ChildProcessWithoutNullStreams, () => void>();
  private closed = false;
  constructor(private readonly options: { limit?: number; onProcess?: Report } = {}) {}
  open(launch: AgentLaunch, events: AgentChannelEvents): Promise<AgentChannel> {
    const limit = this.options.limit ?? 4;
    if (this.closed || (limit > 0 && this.children.size >= limit))
      return Promise.reject(new Error('Agent process limit reached'));
    const cwd = realpathSync(launch.cwd);
    const child = spawn(launch.command, launch.args, {
      cwd,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: agentEnvironment(launch, cwd),
    });
    const lifecycle = channel(child, events, (pid, event, stderr) => {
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
  events: AgentChannelEvents,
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
  const lost = () => {
    if (ended) return;
    ended = true;
    markClosed();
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
  child.on('exit', close);
  child.on('close', lost);
  const ready = new Promise<AgentChannel>((resolveOpen, reject) => {
    child.once('error', (error) => {
      lost();
      reject(error);
    });
    child.once('spawn', () => {
      report(child.pid!, 'started', '');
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
    let newline = buffer.indexOf('\n');
    while (newline >= 0 && newline <= 4_194_304) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) events.line(line);
      newline = buffer.indexOf('\n');
    }
    if (buffer.length > 4_194_304) {
      failed = true;
      events.lost();
      close();
    }
  });
}
function launchConfig(launch: AgentLaunch, cwd: string): object {
  const developer_instructions = launch.translate_sources
    ? (launch.ruleText ??
      launch.rules.map((path) => readFileSync(resolve(cwd, path), 'utf8')).join('\n\n'))
    : '';
  return {
    ...(launch.harness_model ? { model: launch.harness_model } : {}),
    ...(launch.translate_sources
      ? {
          developer_instructions,
          skills: {
            config: launch.skills.map((path) => ({
              path: realpathSync(resolve(cwd, path)),
              enabled: true,
            })),
          },
        }
      : {}),
  };
}

function agentEnvironment(launch: AgentLaunch, cwd: string): NodeJS.ProcessEnv {
  const env = commandEnvironment();
  // Direct port callers use Codex native discovery unless translation is explicit.
  const launcher = launch.launcher ?? 'codex';
  const codex = launcher === 'codex';
  if (launch.harness_model && !codex && launcher !== 'claude-code')
    throw new Error('Model mapping requires a known harness; use args or env for other agents');
  const names = [
    'USER',
    'LOGNAME',
    'SHELL',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'CLAUDE_CONFIG_DIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'ComSpec',
    'PATHEXT',
    'TEMP',
    'TMP',
    ...(codex ? ['CODEX_HOME', 'CODEX_PATH'] : []),
    ...(launch.env_allow ?? []),
  ];
  for (const key of names) {
    assertEnvironmentName(key);
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [name, value] of Object.entries(launch.env ?? {})) {
    assertEnvironmentName(name);
    env[name] = value;
  }
  if (launch.harness_model && launcher === 'claude-code')
    env['ANTHROPIC_MODEL'] = launch.harness_model;
  if (codex) codexEnvironment(env, launch, cwd);
  return env;
}

function codexEnvironment(env: NodeJS.ProcessEnv, launch: AgentLaunch, cwd: string): void {
  if (launch.translate_sources || launch.harness_model)
    env['CODEX_CONFIG'] = JSON.stringify(launchConfig(launch, cwd));
}

function assertEnvironmentName(name: string): void {
  if (/^OVH_|^CODEX_CONFIG$/i.test(name)) throw new Error('Reserved agent environment name');
}

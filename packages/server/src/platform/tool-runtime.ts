import type { JsonValue, RuntimeConfig } from '@ovh/core/contracts';
import { resolve } from 'node:path';
import { ToolProcesses } from './tool-process';
import { ToolFiles, stringArgument } from './tool-files';
import { fetchPage } from './tool-web';

export class ToolRuntime {
  readonly processes: ToolProcesses;
  private readonly files: ToolFiles;
  private abort = new AbortController();
  private readonly bytes: number;
  private readonly timeout: number;
  private readonly domains: RuntimeConfig['profile']['tools'];
  constructor(cwd: string, profile: RuntimeConfig['profile']) {
    this.domains = profile.tools;
    this.bytes = profile.tools?.output_bytes ?? 65536;
    this.timeout = profile.tools?.timeout_ms ?? 600000;
    this.processes = new ToolProcesses(
      cwd,
      this.bytes,
      resolve(cwd, profile.tools?.files?.root ?? '.'),
    );
    this.files = new ToolFiles(cwd, this.bytes, profile.tools?.files?.root);
  }
  async execute(name: string, input: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
    if (name === 'bash') {
      const result = await this.processes.run(
        ['bash', '--noprofile', '--norc', '-c', stringArgument(input, 'command')],
        '',
        this.timeout,
        signal,
        true,
      );
      const status =
        result.timedOut || result.exitCode < 0
          ? 'unknown'
          : result.exitCode === 0
            ? 'succeeded'
            : 'failed';
      return { ...result, status };
    }
    if (name === 'glob' || name === 'grep') return this.files.search(name, input);
    if (name === 'web_fetch')
      return fetchPage({
        url: stringArgument(input, 'url'),
        domains: this.domains?.web_fetch,
        bytes: this.bytes,
        timeout: this.timeout,
        signal: signal ?? this.abort.signal,
      });
    if (['read', 'write', 'edit'].includes(name)) return this.files.file(name, input);
    throw new Error('Unknown built-in implementation');
  }
  close(): void {
    this.stop();
    this.processes.stop(true);
  }
  stop(): void {
    this.processes.stop();
    this.abort.abort();
    this.abort = new AbortController();
  }
}

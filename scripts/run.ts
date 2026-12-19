import { withoutGitEnvironment } from './environment';

export function run(
  command: string[],
  options: { env?: Record<string, string>; cwd?: string; quiet?: boolean } = {},
): void {
  const result = Bun.spawnSync(command, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: withoutGitEnvironment({ ...process.env, ...options.env }),
    stdout: options.quiet ? 'pipe' : 'inherit',
    stderr: options.quiet ? 'pipe' : 'inherit',
  });
  if (result.exitCode !== 0) {
    if (options.quiet) console.error(new TextDecoder().decode(result.stderr));
    throw new Error(`Failed (${result.exitCode}): ${command.join(' ')}`);
  }
}
export function rejects(command: string[], marker: string, env?: Record<string, string>): void {
  const result = Bun.spawnSync(command, {
    env: withoutGitEnvironment({ ...process.env, ...env }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
  if (result.exitCode === 0 || !output.includes(marker))
    throw new Error(`Guardrail did not reject fixture (${marker}): ${output}`);
}

// Dependency-cruiser exposes rule names separately from paths and messages.
export function rejectsRule(command: string[], name: string): void {
  const args = [...command];
  const output = args.indexOf('--output-type');
  if (output === -1) args.push('--output-type', 'json');
  else args[output + 1] = 'json';
  const result = Bun.spawnSync(args, {
    env: withoutGitEnvironment(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const report = JSON.parse(new TextDecoder().decode(result.stdout)) as {
    summary: {
      advisedExitCode: number;
      violations: Array<{ rule: { name: string; severity: string } }>;
    };
  };
  // JSON reporting exits successfully and records the validation exit code here.
  if (
    result.exitCode !== 0 ||
    report.summary.advisedExitCode === 0 ||
    !report.summary.violations.some(
      (item) => item.rule.name === name && item.rule.severity === 'error',
    )
  )
    throw new Error(`Guardrail did not reject fixture (exact rule ${name})`);
}

export async function runAsync(command: string[]): Promise<void> {
  const process = Bun.spawn(command, {
    env: withoutGitEnvironment(),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await process.exited;
  if (code !== 0) throw new Error(`Failed (${code}): ${command.join(' ')}`);
}

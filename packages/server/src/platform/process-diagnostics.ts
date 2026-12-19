import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { diagnosticMessage, type RuntimeFailure } from '@ovh/core/contracts';
import { diagnosticSecrets } from './diagnostic-secrets';
import { globalFolder } from './runtime';

const levels = ['debug', 'info', 'warn', 'error', 'off'] as const;
type Level = (typeof levels)[number];

export function logRuntimeFailure(failure: RuntimeFailure): void {
  console.error(`OVH ${failure.category} failure at ${failure.location} (${failure.errorClass})`);
}

export function logLevel(value: string): Level {
  switch (value) {
    case 'debug':
    case 'info':
    case 'warn':
    case 'error':
    case 'off':
      return value;
    default:
      throw new Error('--log-level requires debug, info, warn, error, or off');
  }
}

export function processDiagnostics(home = globalFolder(), level: Level = 'info') {
  const state = join(home, 'state');
  const current = join(state, 'server.log');
  const enabled = levels.indexOf(level);
  function log(this: void, severity: Exclude<Level, 'off'>, message: string): void {
    if (enabled > levels.indexOf(severity)) return;
    const line =
      JSON.stringify({
        time: new Date().toISOString(),
        level: severity,
        message: diagnosticSecrets.text(message),
      }) + '\n';
    try {
      mkdirSync(state, { recursive: true, mode: 0o700 });
      if ((statSync(current, { throwIfNoEntry: false })?.size ?? 0) >= 1024 * 1024)
        renameSync(current, current + '.1');
      appendFileSync(current, line, { mode: 0o600 });
    } catch {
      process.stderr.write(
        'Could not write the OVH process log. Check state directory permissions.\n',
      );
    }
  }
  return { log };
}

/** The CLI owns process-level handlers. A fatal error must end the process. */
export function runWithProcessDiagnostics(
  options: { home?: string; logLevel?: Level },
  work: (
    log: ReturnType<typeof processDiagnostics>['log'],
    onStop: (close: () => void) => void,
  ) => Promise<void>,
): Promise<void> {
  const { log } = processDiagnostics(options.home, options.logLevel);
  let stop: (() => void) | undefined;
  // Fatal exit paths run in subprocess tests.
  /* istanbul ignore next */
  const fatal = (kind: string, error: unknown) => {
    const message = diagnosticSecrets.text(diagnosticMessage(error));
    log('error', `${kind}: ${error instanceof Error ? (error.stack ?? message) : message}`);
    process.stderr.write(`${kind}: ${message}\n`);
    try {
      stop?.();
    } finally {
      process.exit(1);
    }
  };
  /* istanbul ignore next */
  const rejected = (error: unknown) => fatal('unhandledRejection', error);
  /* istanbul ignore next */
  const uncaught = (error: unknown) => fatal('uncaughtException', error);
  process.on('unhandledRejection', rejected);
  process.on('uncaughtException', uncaught);
  const warn = console.warn;
  const error = console.error;
  console.warn = (...values: unknown[]) => forward('warn', warn, values);
  console.error = (...values: unknown[]) => forward('error', error, values);
  function forward(
    severity: 'warn' | 'error',
    print: (...values: unknown[]) => void,
    values: unknown[],
  ) {
    const message = values.map(consoleValue).join(' ');
    log(severity, message);
    print(`${new Date().toISOString()} ${diagnosticSecrets.text(message)}`);
  }
  return work(log, (close) => {
    stop = close;
  }).catch((failure: unknown) => {
    process.off('unhandledRejection', rejected);
    process.off('uncaughtException', uncaught);
    console.warn = warn;
    console.error = error;
    log('error', `Startup failed: ${diagnosticMessage(failure)}`);
    stop?.();
    throw failure;
  });
}

function consoleValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  return inspect(value);
}

export function safeProcessError(error: unknown): string {
  return diagnosticSecrets.text(diagnosticMessage(error));
}

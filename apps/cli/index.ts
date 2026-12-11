#!/usr/bin/env bun
import { start, createToken, trust, report, formatReport } from '@ovh/server';
import type { LaunchOptions } from '@ovh/server';

export function argumentsFor(args: string[], cwd: string): LaunchOptions {
  const options: LaunchOptions = { cwd };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--new') options.fresh = true;
    else if (['--host', '--port', '--profile', '--home'].includes(arg ?? '')) {
      const value = args[++i];
      if (!value) throw new Error(`Missing value for ${arg}`);
      switch (arg) {
        case '--host':
          options.host = value;
          break;
        case '--port':
          options.port = Number(value);
          break;
        case '--profile':
          options.profile = value;
          break;
        case '--home':
          options.home = value;
          break;
      }
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}
function printReport(args: string[], cwd: string): void {
  const rest = [...args];
  const sessionId = rest[0] && !rest[0].startsWith('--') ? rest.shift() : undefined;
  const at = rest.indexOf('--as-of');
  const asOf = at < 0 ? undefined : rest.splice(at, 2)[1];
  if (at >= 0 && !asOf) throw new Error('Missing value for --as-of');
  const json = rest.includes('--json');
  const result = report(
    argumentsFor(
      rest.filter((arg) => arg !== '--json'),
      cwd,
    ),
    sessionId,
    asOf,
  );
  console.log(json ? JSON.stringify(result) : formatReport(result));
  if (result.status === 'FAIL') process.exitCode = 1;
}
export function main(args = process.argv.slice(2)): void {
  const command = args[0];
  if (command === 'report') {
    printReport(args.slice(1), process.cwd());
  } else if (command === 'trust') {
    trust(argumentsFor(args.slice(1), process.cwd()));
    console.log('Project configuration trusted.');
  } else if (command === 'token' && args[1] === 'create') {
    const sender = args[2];
    if (!sender || sender.startsWith('--')) throw new Error('Usage: ovh token create <sender>');
    console.log(createToken(argumentsFor(args.slice(3), process.cwd()), sender));
  } else {
    const runtime = start(argumentsFor(args, process.cwd()));
    console.log(runtime.config.values.server.public_url ?? runtime.url);
    const stop = () => {
      runtime.close();
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
}
// Process entry glue is covered by the subprocess smoke test.
/* istanbul ignore if */
if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Startup failed');
    process.exitCode = 1;
  }
}

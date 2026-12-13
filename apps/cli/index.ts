#!/usr/bin/env bun
import {
  launch,
  createToken,
  listTokens,
  revokeToken,
  rotateToken,
  trust,
  setSecret,
  report,
  formatReport,
  interactiveTerminal,
  setupTerminal,
  doctor,
} from '@ovh/server';
import type { LaunchOptions } from '@ovh/server';

const help = `Usage: ovh [options]
       ovh <command> [options]

Start the voice server in the current folder and print its browser URL.

Commands:
  trust                         Trust this folder's project configuration and sources
  token create <sender> [--agent-submit]  Create a sender token, optionally allowing agent jobs
  token list                    List active token IDs and permissions
  token revoke <id>             Revoke a token by its listed ID
  token rotate <id>             Replace an issued token and print the new value
  secrets set <name> [--stdin]  Store a secret from hidden terminal input or stdin
  setup                         Choose a Live provider and enter its key without echo
  doctor                        Check configuration, credentials, connectivity, and ports
  report [session-id]           Report a session (defaults to this folder's latest)

Options:
  --home <path>       Configuration directory (default: ~/.ovh)
  --profile <name>    Select a named profile
  --host <address>    Override the listener address (default: 127.0.0.1)
  --port <number>     Override the listener port (default: 7878)
  --new               Start a fresh session instead of resuming (server only)
  --open              Open the browser after startup (server only, automatic for interactive setup)
  --no-open           Keep the browser closed and print the setup address
  --json              Print JSON (report only)
  --as-of <time>      Report at an ISO timestamp (report only)
  --stdin             Read the secret from stdin (secrets set only)
  -h, --help          Show this help without starting the server

Examples:
  ovh --profile german --open
  ovh trust
  ovh report --json
`;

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
function tokenCommand(args: string[]): void {
  const [action, target, ...rest] = args;
  const options = (values: string[]) => argumentsFor(values, process.cwd());
  if (action === 'list') {
    for (const token of listTokens(options(args.slice(1))))
      console.log(`${token.id}	${token.sender}${token.submit ? '\tagent-submit' : ''}`);
    return;
  }
  if (!action || !target || target.startsWith('--'))
    throw new Error('Usage: ovh token create <sender> | list | revoke <id> | rotate <id>');
  switch (action) {
    case 'create': {
      const config = options(rest.filter((arg) => arg !== '--agent-submit'));
      if (listTokens(config).some((entry) => entry.sender === target))
        console.warn(
          'This sender already has a token. Each token owns separate messages and jobs.',
        );
      console.log(createToken(config, target, rest.includes('--agent-submit')));
      return;
    }
    case 'revoke':
      revokeToken(options(rest), target);
      return;
    case 'rotate':
      console.log(rotateToken(options(rest), target));
      return;
    default:
      throw new Error('Unknown token command');
  }
}

export function main(args = process.argv.slice(2)): void | Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  const command = args[0];
  if (command === 'secrets') {
    return secretCommand(args);
  } else if (command === 'report') {
    printReport(args.slice(1), process.cwd());
  } else if (command === 'trust') {
    trust(argumentsFor(args.slice(1), process.cwd()));
    console.log('Project configuration trusted.');
  } else if (command === 'token') {
    tokenCommand(args.slice(1));
  } else if (command === 'setup') {
    return setupTerminal(argumentsFor(args.slice(1), process.cwd()));
  } else if (command === 'doctor') {
    return doctor(argumentsFor(args.slice(1), process.cwd())).then((checks) => {
      for (const { status, message } of checks) console.log(`${status} ${message}`);
      if (checks.some(({ status }) => status === 'FAIL')) process.exitCode = 1;
    });
  } else {
    return serve(args);
  }
}

async function serve(args: string[]): Promise<void> {
  const allowOpen = !args.includes('--no-open');
  const explicitOpen = allowOpen && args.includes('--open');
  const options = argumentsFor(
    args.filter((arg) => arg !== '--open' && arg !== '--no-open'),
    process.cwd(),
  );
  const { runtime, open, setupUrl } = await launch(options, explicitOpen);
  const stop = () => {
    runtime.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const needsSetup = await runtime.setupIssue();
  const autoOpen = needsSetup && setupUrl && allowOpen && (interactiveTerminal() || explicitOpen);
  if (autoOpen) console.log(`Setup needed, opening ${setupUrl}`);
  else console.log(runtime.config.values.server.public_url ?? runtime.url);
  if (runtime.apiUrl) console.log(`Local API: ${runtime.apiUrl}`);
  if (needsSetup && !autoOpen) {
    console.log(
      setupUrl
        ? `Setup needed. Open ${setupUrl} or stop this server and run ovh setup.`
        : 'Setup needed. Start OVH with a local listener and no public URL, then run ovh setup.',
    );
  }
  await open(autoOpen ? setupUrl : undefined);
}
// Process entry glue is covered by the subprocess smoke test.
/* istanbul ignore if */
if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Startup failed');
    process.exitCode = 1;
  }
}

function secretCommand(args: string[]): Promise<void> {
  const name = args[2];
  if (args[1] !== 'set' || !name || name.startsWith('--'))
    throw new Error('Usage: ovh secrets set <name> [--stdin] [options]');
  const rest = args.slice(3);
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--stdin') continue;
    if (!['--home', '--profile', '--host', '--port'].includes(flag ?? ''))
      throw new Error('Secret values are accepted only from terminal input or --stdin');
    if (!rest[++i]) throw new Error('Missing secret command option value');
  }
  const stdin = rest.includes('--stdin');
  return setSecret(
    argumentsFor(
      rest.filter((arg) => arg !== '--stdin'),
      process.cwd(),
    ),
    name,
    stdin,
  ).then(() => {
    console.log('Secret stored.');
  });
}

#!/usr/bin/env bun
import {
  launch,
  version,
  createToken,
  listTokens,
  revokeToken,
  rotateToken,
  setTokenTranscriptVerify,
  previewMessageAccess,
  setMessageAccess,
  setMessageAccessMode,
  trust,
  setSecret,
  report,
  readUsage,
  endCall,
  formatReport,
  exportReportAudio,
  exportDiagnosticBundle,
  logLevel,
  runWithProcessDiagnostics,
  safeProcessError,
  interactiveTerminal,
  setupTerminal,
  doctor,
  listMcp,
  loginMcp,
  logoutMcp,
  previewTransition,
  applyTransition,
  restoreTransition,
  updateInstallation,
} from '@ovh/server';
import type { LaunchOptions } from '@ovh/server';

const help = `Usage: ovh [options]
       ovh <command> [options]

Start the voice server in the current folder and print its browser URL.

Commands:
  trust                         Trust this folder's project configuration and sources
  token create <sender> [--agent-submit] [--transcript-verify]  Create a sender token with optional grants
  token list                    List active token IDs and permissions
  token revoke <id>             Revoke a token by its listed ID
  token rotate <id>             Replace an issued token and print the new value
  token transcript-verify <id> on|off  Change transcript verification for an issued token
  message-access preview        Show how standalone message access differs between modes
  message-access grant <principal> <conversation-id>  Allow standalone messages in one conversation
  message-access revoke <principal>  End standalone access for this client
  message-access mode transition|restricted  Set the standalone message policy
  secrets set <name> [--stdin]  Store a secret from hidden terminal input or stdin
  mcp list [--json]             List configured MCP servers and their status
  mcp login <server> [--no-browser] Sign in to an HTTP MCP server on this computer
  mcp logout <server>            Remove saved OAuth credentials from this computer
  migrate preview [--profile <name>] Review settings to keep for this working folder
  migrate apply <plan>          Import the reviewed settings for this working folder
  migrate restore               Restore the previous start for this working folder
  setup                         Choose a Live provider and enter its key without echo
  doctor                        Check configuration, credentials, connectivity, and ports
  update                        Update an installer-managed archive or show update instructions
  report [session-id]           Report the active call or latest recorded session
  usage --from <time> --until <time> [--offset <n>]  Read installation usage as JSON
  call end                      End the running voice call in this home

Options:
  --home <path>       Configuration directory (default: ~/.ovh)
  --profile <name>    Use an existing named profile
  --host <address>    Override the listener address (default: 127.0.0.1)
  --port <number>     Override the listener port (default: 7878)
  --new               Start a fresh session instead of resuming (server only)
  --open              Open the browser after startup (server only, automatic for interactive setup)
  --no-open           Keep the browser closed and print the setup address
  --json              Print JSON (report or mcp list)
  --log-level <level>  Process log level: debug, info, warn, error, off (server only)
  --bundle <directory>  Write a diagnostic bundle to a new directory (report only)
  --hearing-capture   Capture hearing-test output locally (server only, default off)
  --hearing-window <seconds>  Keep the latest recording (default 120, 0 for no limit)
  --export-audio <directory>  Write the report and capture to a new directory (report only)
  --as-of <time>      Report at an ISO timestamp (report only)
  --stdin             Read the secret from stdin (secrets set only)
  --version           Print the build version without starting the server
  -h, --help          Show this help without starting the server

Examples:
  ovh --open
  ovh trust
  ovh report --json
  ovh usage --from 2027-01-01T00:00:00Z --until 2027-02-01T00:00:00Z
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
function printReport(args: string[], cwd: string): void | Promise<void> {
  const rest = [...args];
  const sessionId = rest[0] && !rest[0].startsWith('--') ? rest.shift() : undefined;
  const asOf = takeValue(rest, '--as-of');
  const directory = takeValue(rest, '--export-audio');
  const bundle = takeValue(rest, '--bundle');
  const json = rest.includes('--json');
  const options = argumentsFor(
    rest.filter((arg) => arg !== '--json'),
    cwd,
  );
  const result = report(options, sessionId, asOf);
  if (directory) exportReportAudio(options, result, directory);
  const print = () => {
    console.log(json ? JSON.stringify(result) : formatReport(result));
    if (result.status === 'FAIL') process.exitCode = 1;
  };
  if (bundle) return exportDiagnosticBundle(options, result, bundle).then(print);
  print();
}
function printUsage(args: string[], cwd: string): void {
  const from = takeValue(args, '--from');
  const until = takeValue(args, '--until');
  const offset = Number(takeValue(args, '--offset') ?? '0');
  if (!from || !until) throw new Error('Usage requires --from and --until');
  console.log(JSON.stringify(readUsage(argumentsFor(args, cwd), { from, until, offset }), null, 2));
}
function takeValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
  args.splice(index, 2);
  return value;
}

function tokenCommand(args: string[]): void {
  const [action, target, ...rest] = args;
  const options = (values: string[]) => argumentsFor(values, process.cwd());
  if (action === 'list') {
    for (const token of listTokens(options(args.slice(1)))) {
      const grants = [
        token.submit && 'agent-submit',
        token.transcriptVerify && 'transcript:verify',
      ];
      console.log([token.id, token.sender, ...grants.filter(Boolean)].join('\t'));
    }
    return;
  }
  if (!action || !target || target.startsWith('--'))
    throw new Error(
      'Usage: ovh token create <sender> | list | revoke <id> | rotate <id> | transcript-verify <id> on|off',
    );
  switch (action) {
    case 'create': {
      const config = options(
        rest.filter((arg) => !['--agent-submit', '--transcript-verify'].includes(arg)),
      );
      if (listTokens(config).some((entry) => entry.sender === target))
        console.warn(
          'This sender already has a token. Each token owns separate messages and jobs.',
        );
      console.log(
        createToken(
          config,
          target,
          rest.includes('--agent-submit'),
          rest.includes('--transcript-verify'),
        ),
      );
      return;
    }
    case 'revoke':
      revokeToken(options(rest), target);
      return;
    case 'rotate':
      console.log(rotateToken(options(rest), target));
      return;
    case 'transcript-verify': {
      const [enabled, ...flags] = rest;
      if (enabled !== 'on' && enabled !== 'off')
        throw new Error('Usage: ovh token transcript-verify <id> on|off');
      setTokenTranscriptVerify(options(flags), target, enabled === 'on');
      return;
    }
    default:
      throw new Error('Unknown token command');
  }
}

function messageAccessCommand(args: string[]): void {
  const [action, ...rest] = args;
  const options = (flags: string[]) => argumentsFor(flags, process.cwd());
  if (action === 'preview') {
    console.log(JSON.stringify(previewMessageAccess(options(rest)), null, 2));
    return;
  }
  const [target, ...flags] = rest;
  if (action === 'mode' && (target === 'transition' || target === 'restricted')) {
    setMessageAccessMode(options(flags), target);
    return;
  }
  if (action === 'revoke' && target) {
    setMessageAccess(options(flags), target, null);
    return;
  }
  if (action === 'grant' && target && flags[0] && !flags[0].startsWith('-')) {
    setMessageAccess(options(flags.slice(1)), target, flags[0]);
    return;
  }
  throw new Error(
    'Usage: ovh message-access preview | grant <principal> <conversation-id> | revoke <principal> | mode transition|restricted',
  );
}

function mcpCommand(args: string[]): void | Promise<void> {
  const rest = [...args];
  const action = rest.shift();
  const home = takeValue(rest, '--home');
  const profile = takeValue(rest, '--profile');
  const options = {
    cwd: process.cwd(),
    ...(home ? { home } : {}),
    ...(profile ? { profile } : {}),
  };
  if (action === 'list' && (rest.length === 0 || (rest.length === 1 && rest[0] === '--json')))
    return listMcp(options).then(({ servers, diagnostics }) => {
      if (rest[0] === '--json') console.log(JSON.stringify({ servers, diagnostics }));
      else {
        for (const diagnostic of diagnostics) console.warn(diagnostic);
        for (const { name, transport, status } of servers)
          console.log(`${JSON.stringify(name)}	${transport}	${status}`);
      }
    });
  const server = rest.shift();
  if (server && !server.startsWith('-')) {
    if (
      action === 'login' &&
      (rest.length === 0 || (rest.length === 1 && rest[0] === '--no-browser'))
    )
      return loginMcp(options, server, rest.length === 0).then(() => {
        console.log('Signed in. The running service uses this grant on its next MCP request.');
      });
    if (action === 'logout' && rest.length === 0)
      return logoutMcp(options, server).then(() => {
        console.log('Saved OAuth grant removed.');
      });
  }
  throw new Error('Usage: ovh mcp list [--json] | login <server> [--no-browser] | logout <server>');
}

export function main(args = process.argv.slice(2)): void | Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  if (args[0] === 'message-access') return messageAccessCommand(args.slice(1));
  return runCommand(args);
}

function runCommand(args: string[]): void | Promise<void> {
  const command = args[0];
  switch (command) {
    case '--version':
      return printVersion(args);
    case 'secrets':
      return secretCommand(args);
    case 'report':
      return printReport(args.slice(1), process.cwd());
    case 'usage':
      return printUsage(args.slice(1), process.cwd());
    case 'call':
      return callCommand(args);
    case 'trust':
      trust(argumentsFor(args.slice(1), process.cwd()));
      console.log('Project configuration trusted.');
      return;
    case 'token':
      return tokenCommand(args.slice(1));
    case 'mcp':
      return mcpCommand(args.slice(1));
    case 'migrate':
      return migrateCommand(args.slice(1));
    case 'setup':
      return setupTerminal(argumentsFor(args.slice(1), process.cwd()));
    case 'update':
      if (args.length !== 1) throw new Error('Usage: ovh update');
      console.log(updateInstallation());
      return;
    case 'doctor':
      return doctor(argumentsFor(args.slice(1), process.cwd())).then((checks) => {
        for (const { status, message } of checks) console.log(`${status} ${message}`);
        if (checks.some(({ status }) => status === 'FAIL')) process.exitCode = 1;
      });
    case undefined:
    default:
      return serve(args);
  }
}

function printVersion(args: string[]) {
  if (args.length !== 1) return serve(args);
  console.log(version);
}

function callCommand(args: string[]) {
  if (args[1] !== 'end') throw new Error('Usage: ovh call end [--home <path>]');
  return endCall(argumentsFor(args.slice(2), process.cwd())).then(({ ended }) => {
    console.log(ended ? 'Call ended.' : 'No call is running.');
  });
}

function serverOptions(args: string[], cwd: string): LaunchOptions {
  const hearing = args.includes('--hearing-capture');
  const rest = args.filter((arg) => !['--open', '--no-open', '--hearing-capture'].includes(arg));
  const window = takeValue(rest, '--hearing-window');
  const level = takeValue(rest, '--log-level');
  if (window !== undefined && !hearing)
    throw new Error('--hearing-window requires --hearing-capture');
  const options = argumentsFor(rest, cwd);
  if (level !== undefined) options.logLevel = logLevel(level);
  if (hearing) options.hearingCaptureSeconds = window === undefined ? 120 : Number(window);
  return options;
}

async function serve(args: string[]): Promise<void> {
  const allowOpen = !args.includes('--no-open');
  const explicitOpen = allowOpen && args.includes('--open');
  const options = serverOptions(args, process.cwd());
  return runWithProcessDiagnostics(options, (log, register) =>
    startServer(options, { allowOpen, explicitOpen, log, register }),
  );
}

async function startServer(
  options: LaunchOptions,
  ports: {
    allowOpen: boolean;
    explicitOpen: boolean;
    log: Parameters<Parameters<typeof runWithProcessDiagnostics>[1]>[0];
    register(this: void, close: () => void): void;
  },
): Promise<void> {
  const { allowOpen, explicitOpen, log, register } = ports;
  log('debug', 'Starting OVH');
  const { runtime, open, setupUrl } = await launch(options, explicitOpen);
  log('info', 'Server started');
  const close = () => {
    runtime.close();
    log('info', 'Server stopped');
  };
  register(close);
  const stop = () => {
    close();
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
    console.error(safeProcessError(error));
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

function migrateCommand(args: string[]): void {
  const [action, ...rest] = args;
  const home = takeValue(rest, '--home');
  const options = { cwd: process.cwd(), ...(home === undefined ? {} : { home }) };
  const profile = action === 'preview' ? takeValue(rest, '--profile') : undefined;
  if (action === 'preview' && !rest.length)
    console.log(previewTransition({ ...options, ...(profile === undefined ? {} : { profile }) }));
  else if (action === 'apply' && rest.length === 1) console.log(applyTransition(options, rest[0]!));
  else if (action === 'restore' && !rest.length) console.log(restoreTransition(options));
  else throw new Error('Usage: ovh migrate preview [--profile <name>] | apply <plan> | restore');
}

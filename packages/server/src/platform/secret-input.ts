import type { ReadStream, WriteStream } from 'node:tty';

export interface SecretInputPorts {
  input: Pick<
    ReadStream,
    'isTTY' | 'isRaw' | 'setRawMode' | 'pause' | 'resume' | 'on' | 'removeListener'
  >;
  output: Pick<WriteStream, 'write'>;
  interrupt: {
    once(signal: 'SIGINT', callback: () => void): unknown;
    removeListener(signal: 'SIGINT', callback: () => void): unknown;
  };
  piped(): Promise<string>;
}
/** Read a credential without echo. Values never appear in argv or an environment variable. */
export async function secretInput(stdin = false, ports = terminalPorts()): Promise<string> {
  if (stdin && ports.input.isTTY) throw new Error('--stdin requires a pipe, not a terminal');
  if (!stdin && !ports.input.isTTY) throw new Error('A terminal is required, or use --stdin');
  const value = stdin
    ? (await ports.piped()).replace(/\r?\n$/, '')
    : await terminalInput('Secret: ', false, ports);
  if (!value) throw new Error('Secret must not be empty');
  return value;
}

function terminalPorts(): SecretInputPorts {
  return {
    input: process.stdin,
    output: process.stderr,
    interrupt: process,
    piped: () => Bun.stdin.text(),
  };
}

export function interactiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function terminalInput(
  prompt: string,
  echo: boolean,
  ports = terminalPorts(),
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const { input, output, interrupt } = ports;
  if (!input.isTTY) throw new Error('This command requires a terminal. Run it interactively.');
  return new Promise((resolve, reject) => {
    let value = '';
    const previous = input.isRaw;
    const finish = (error?: Error) => {
      input.setRawMode(previous);
      input.pause();
      input.removeListener('data', data);
      interrupt.removeListener('SIGINT', interrupted);
      signal?.removeEventListener('abort', interrupted);
      output.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const interrupted = () => finish(new Error('Secret input cancelled'));
    const data = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003' || char === '\u0004') {
          interrupted();
          return;
        }
        if (char === '\r' || char === '\n') {
          finish();
          return;
        }
        if (char === '\u007f' || char === '\b') {
          if (echo && value) output.write('\b \b');
          value = value.slice(0, -1);
        } else if (char >= ' ') {
          value += char;
          if (echo) output.write(char);
        }
      }
    };
    input.setRawMode(true);
    input.on('data', data);
    interrupt.once('SIGINT', interrupted);
    signal?.addEventListener('abort', interrupted, { once: true });
    output.write(prompt);
    input.resume();
  });
}

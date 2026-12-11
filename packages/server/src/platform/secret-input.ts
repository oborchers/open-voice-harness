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
export async function secretInput(
  stdin = false,
  ports: SecretInputPorts = {
    input: process.stdin,
    output: process.stderr,
    interrupt: process,
    piped: () => Bun.stdin.text(),
  },
): Promise<string> {
  if (stdin) {
    if (ports.input.isTTY) throw new Error('--stdin requires a pipe, not a terminal');
    const value = (await ports.piped()).replace(/\r?\n$/, '');
    if (!value) throw new Error('Secret must not be empty');
    return value;
  }
  const { input, output, interrupt } = ports;
  if (!input.isTTY) throw new Error('A terminal is required, or use --stdin');
  output.write('Secret: ');
  return new Promise((resolve, reject) => {
    let value = '';
    const previous = input.isRaw;
    const finish = (error?: Error) => {
      input.setRawMode(previous);
      input.pause();
      input.removeListener('data', data);
      interrupt.removeListener('SIGINT', interrupted);
      output.write('\n');
      if (error) reject(error);
      else if (!value) reject(new Error('Secret must not be empty'));
      else resolve(value);
    };
    const interrupted = () => finish(new Error('Secret input cancelled'));
    const data = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          interrupted();
          return;
        }
        if (char === '\r' || char === '\n') {
          finish();
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    input.setRawMode(true);
    input.on('data', data);
    interrupt.once('SIGINT', interrupted);
    input.resume();
  });
}

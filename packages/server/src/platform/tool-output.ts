import { closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';

type Channel = 'stdout' | 'stderr';
interface StreamOutput {
  size: number;
  prefix: Buffer[];
  decoder: TextDecoder;
  text: string;
  file?: string;
  handle?: number;
}
function streamOutput(): StreamOutput {
  return { size: 0, prefix: [], decoder: new TextDecoder(), text: '' };
}
/** Bounded previews with byte-exact overflow files. Hook callers do not enable files. */
export class CommandOutput {
  private readonly streams = { stdout: streamOutput(), stderr: streamOutput() };
  private directory: string | undefined;
  constructor(
    private readonly bytes: number,
    private readonly root?: string,
  ) {}
  collect(key: Channel, chunk: Buffer): void {
    const stream = this.streams[key];
    const remaining = Math.max(0, this.bytes - stream.size);
    stream.text += stream.decoder.decode(chunk.subarray(0, remaining), { stream: true });
    if (this.root !== undefined) this.persist(key, chunk);
    stream.size += chunk.byteLength;
  }
  private persist(key: Channel, chunk: Buffer): void {
    const stream = this.streams[key];
    if (stream.handle === undefined && stream.size + chunk.byteLength <= this.bytes) {
      stream.prefix.push(Buffer.from(chunk));
      return;
    }
    if (stream.handle === undefined) {
      this.directory ??= mkdtempSync(join(this.root!, '.ovh-output-'));
      stream.file = join(this.directory, `${key}.txt`);
      stream.handle = openSync(stream.file, 'wx', 0o600);
      for (const prefix of stream.prefix) writeSync(stream.handle, prefix);
      stream.prefix = [];
    }
    writeSync(stream.handle, chunk);
  }
  close(): void {
    for (const stream of Object.values(this.streams)) {
      if (stream.handle !== undefined) closeSync(stream.handle);
      delete stream.handle;
    }
  }
  result() {
    const { stdout, stderr } = this.streams;
    return {
      stdout: stdout.text + stdout.decoder.decode(),
      stderr: stderr.text + stderr.decoder.decode(),
      truncated: stdout.size > this.bytes || stderr.size > this.bytes,
      ...(this.directory
        ? {
            outputFiles: {
              ...(stdout.file ? { stdout: stdout.file } : {}),
              ...(stderr.file ? { stderr: stderr.file } : {}),
            },
            outputBytes: { stdout: stdout.size, stderr: stderr.size },
            outputNotice:
              'Preview truncated. Complete output is saved in outputFiles; read it in ranges.',
          }
        : {}),
    };
  }
}

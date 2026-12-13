import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { LineCounter, parse as parseYaml, YAMLParseError } from 'yaml';

/** Read through the YAML delimiter only. A large body never consumes catalog space. */
function header(path: string): string {
  const fd = openSync(path, 'r');
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Source must be a regular file');
    const chunk = Buffer.alloc(4096);
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const length = readSync(fd, chunk, 0, chunk.length, null);
      text += decoder.decode(chunk.subarray(0, length), { stream: length > 0 });
      if (!text.startsWith('---\n') && !text.startsWith('---\r\n'))
        throw new Error('Missing skill or agent frontmatter');
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (match) return match[1]!;
      if (!length) throw new Error('Unterminated skill or agent frontmatter');
    }
  } finally {
    closeSync(fd);
  }
}
export function markdownMetadata(path: string): Record<string, unknown> {
  const yaml = header(path);
  const lineCounter = new LineCounter();
  let fields: unknown;
  try {
    fields = parseYaml(yaml, {
      schema: 'failsafe',
      maxAliasCount: 0,
      uniqueKeys: true,
      prettyErrors: false,
      lineCounter,
    });
  } catch (error) {
    if (!(error instanceof YAMLParseError)) throw error;
    const { line, col } = lineCounter.linePos(error.pos[0]);
    // The opening delimiter occupies the first line of the Markdown file.
    throw new Error(
      `Invalid YAML frontmatter at line ${line + 1}, column ${col}: ${error.message}`,
      {
        cause: error,
      },
    );
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    throw new Error('Frontmatter must be a mapping');
  return fields as Record<string, unknown>;
}
export function skillMetadata(path: string): { name: string; description: string } {
  const { name, description } = markdownMetadata(path);
  if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64)
    throw new Error('Invalid skill name');
  if (typeof description !== 'string' || !description.trim() || [...description].length > 1024)
    throw new Error('Invalid skill description');
  return { name, description: description.trim() };
}

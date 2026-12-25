import type { JsonValue, LiveTool, RuntimeConfig } from '@ovh/core/contracts';
import { definition } from '@ovh/tools';
import type { Tools } from '@ovh/tools';

export const instructionReader = 'read_live_instructions';
type Part = { source: string; text: string };

function instructionReaderEnabled(profile: RuntimeConfig['profile']): boolean {
  const allow = profile.tools?.enabled;
  return !allow || allow.includes(instructionReader);
}

/** The reader for instruction sources that did not fit into the Live startup. */
export function instructionReaderDefinition(sources: number): LiveTool {
  const declared = definition(
    instructionReader,
    'Read a page of a referenced Live instruction source.',
    {
      source: {
        type: 'integer',
        minimum: 1,
        maximum: sources,
        description: 'Number of the instruction source, as the reference to it names it.',
      },
      offset: {
        type: 'integer',
        minimum: 0,
        description: 'Character position to start at, such as nextOffset. Omit to start at 0.',
      },
    },
  );
  return {
    ...declared,
    parameters: { ...(declared.parameters as Record<string, JsonValue>), required: ['source'] },
    effect: 'read',
  };
}

export function registerInstructionReader(
  tools: Tools,
  sources: readonly Part[],
  profile: RuntimeConfig['profile'],
): void {
  if (!sources.length || !instructionReaderEnabled(profile)) return;
  const bytes = Math.min(16384, profile.tools?.output_bytes ?? 65536);
  tools.registerTool(
    instructionReaderDefinition(sources.length),
    (input) => {
      const { source, offset = 0 } = input as { source: number; offset?: number };
      const part = sources[source - 1]!;
      return Promise.resolve(readPage(part, offset, bytes));
    },
    `tool:${instructionReader}`,
  );
}

function readPage(part: Part, offset: number, bytes: number) {
  if (offset > part.text.length) throw new Error('Invalid instruction offset');
  const encoder = new TextEncoder();
  const length = Math.min(part.text.length - offset, bytes);
  let low = 0;
  let high = length + 1;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    const text = part.text.slice(offset, offset + middle);
    if (encoder.encode(JSON.stringify(text)).length <= bytes) low = middle;
    else high = middle;
  }
  let end = offset + low;
  // Do not separate the two code units of a supplementary character.
  if (end < part.text.length && /[\uDC00-\uDFFF]/u.test(part.text.charAt(end))) end--;
  return {
    source: part.source,
    text: part.text.slice(offset, end),
    nextOffset: end < part.text.length ? end : null,
  };
}

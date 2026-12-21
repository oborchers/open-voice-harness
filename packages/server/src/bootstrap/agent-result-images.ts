import { extractResultImages } from '@ovh/core';
import type {
  AcpOutputEntry,
  AcpOutputWriter,
  JsonValue,
  ResultImageKeeper,
  TranscriptAttachment,
} from '@ovh/core/contracts';
import { digest } from '../platform/runtime';

const replayed = 'Image from an earlier turn omitted.';

/**
 * Takes the images out of each ACP update before it is journalled. Images of the running
 * turn are stored once per task and handed to `add` for the result entry.
 */
export function capturingImages(
  writer: AcpOutputWriter,
  keep: ResultImageKeeper,
  add: (attachments: TranscriptAttachment[]) => void,
): AcpOutputWriter {
  // Adapters repeat content across the updates of one tool call.
  const known = new Map<string, TranscriptAttachment>();
  return {
    flush: () => writer.flush(),
    write(entry: AcpOutputEntry) {
      const added: TranscriptAttachment[] = [];
      const kept = extractResultImages(entry as unknown as JsonValue, (data) => {
        if (entry.phase !== 'turn')
          return { kind: 'file', reference: 'ovh:unshown', problem: replayed };
        const key = digest.hash(data);
        const prior = known.get(key);
        if (prior) return prior;
        const stored = keep(data);
        known.set(key, stored);
        added.push(stored);
        return stored;
      });
      if (added.length) add(added);
      writer.write(kept.value as unknown as AcpOutputEntry);
    },
  };
}

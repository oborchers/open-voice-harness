import { extractResultImages, imageNote } from '@ovh/core';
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
  // Adapters repeat images across the updates of one tool call. Keyed by length, then
  // digest, so no image data stays in memory and only candidates are hashed.
  const known = new Map<number, Map<string, TranscriptAttachment>>();
  const find = (data: string) => known.get(data.length)?.get(digest.hash(data));
  const recall = (text: string) => {
    const prior = find(text);
    return prior && imageNote(prior);
  };
  return {
    flush: () => writer.flush(),
    write(entry: AcpOutputEntry) {
      const added: TranscriptAttachment[] = [];
      const store = (data: string): TranscriptAttachment => {
        if (entry.phase !== 'turn')
          return { kind: 'file', reference: 'ovh:unshown', problem: replayed };
        const prior = find(data);
        if (prior) return prior;
        const stored = keep(data);
        const sameLength = known.get(data.length) ?? new Map<string, TranscriptAttachment>();
        known.set(data.length, sameLength.set(digest.hash(data), stored));
        added.push(stored);
        return stored;
      };
      const kept = extractResultImages(entry as unknown as JsonValue, store, recall);
      if (added.length) add(added);
      writer.write(kept.value as unknown as AcpOutputEntry);
    },
  };
}

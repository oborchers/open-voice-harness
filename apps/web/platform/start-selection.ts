import { ApiError } from './api';
import type { MicrophoneMemory } from './microphone-memory';

/** Selects the conversation of a start. Early means before the microphone is open. */
export type Select = (current: () => boolean, early: boolean) => Promise<void>;
/** Settles once the server may be spoken to. */
export type Selection = (microphone: Promise<void>) => Promise<void>;

const callRunning = (error: unknown) => error instanceof ApiError && error.code === 'call_running';

/**
 * The selections of all starts, one after another, so an ended start never overtakes a newer one.
 * A start selects beside its microphone when this browser was allowed one before. A running call
 * refuses that, and is taken over only once the microphone is open.
 */
export function startSelections(memory: MicrophoneMemory) {
  let last: Promise<unknown> = Promise.resolve();
  return (select: Select, current: () => boolean, resumed: boolean): Selection => {
    const early = !resumed && memory.allowed();
    const run = (beforeMicrophone: boolean) => {
      const next = last.then(() => (current() ? select(current, beforeMicrophone) : undefined));
      last = next.catch(() => {});
      return next;
    };
    return async (microphone) => {
      if (early) {
        try {
          return await run(true);
        } catch (error) {
          if (!callRunning(error)) throw error;
        }
      }
      await microphone;
      await run(false);
    };
  };
}

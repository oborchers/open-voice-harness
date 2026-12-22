import type { Scheduler } from '@ovh/core/contracts';

export type TimedScheduler = Scheduler & { now?(): number };

const stepMs = 100;
const toleranceMs = 30;
const steadySteps = 2;
const limitMs = 1000;

function wallTime(scheduler: TimedScheduler): number {
  return scheduler.now?.() ?? performance.now();
}

/** Reads how many milliseconds of wall time the audio clock has not rendered since this call. */
export function audioClock(context: AudioContext, scheduler: TimedScheduler): () => number {
  const wall = wallTime(scheduler);
  const audio = context.currentTime;
  return () => wallTime(scheduler) - wall - (context.currentTime - audio) * 1000;
}

/**
 * Resolves once the audio clock keeps pace with wall time, at the latest after one second.
 * A phone stalls that clock for a moment when the call switches the microphone on, and a
 * sound that starts inside the stall crackles.
 */
export function steadyAudio(context: AudioContext, scheduler: TimedScheduler): Promise<void> {
  const started = wallTime(scheduler);
  let steady = 0;
  return new Promise((resolve) => {
    const step = () => {
      const lost = audioClock(context, scheduler);
      scheduler.after(stepMs, () => {
        // A clock that jumps ahead to catch up is not steady either.
        steady = Math.abs(lost()) <= toleranceMs ? steady + 1 : 0;
        if (steady >= steadySteps || wallTime(scheduler) - started >= limitMs) resolve();
        else step();
      });
    };
    step();
  });
}

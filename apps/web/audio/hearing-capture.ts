import type { PlaybackProgress } from '@ovh/core/contracts';
import type { WorkletEvent } from './bridge';

export type HearingOutput = Extract<WorkletEvent, { type: 'hearing-output' }>;

export function hearingOutput(
  samples: Float32Array,
  frame: number,
  rate: number,
  progress?: PlaybackProgress,
): HearingOutput {
  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  samples.forEach((value, i) => {
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(value * 32768))), true);
  });
  return { type: 'hearing-output', pcm, frame, rate, progress };
}

/** Original procedural synthesis. MIT. No samples or recordings. */
import { rate, type Stereo } from './earcon-synthesis';

export type WorkingSound = 'wood-low' | 'wood-deep' | 'drop-soft';

type Recipe = {
  /** Frequency and level of each partial. Partials above 300 Hz carry it on a phone speaker. */
  partials: [hertz: number, level: number][];
  attack: number;
  decay: number;
  seconds: number;
  /** Peaks stay far below the call sounds, which are mastered to about -20 LUFS. */
  peak: number;
};

const recipes: Record<WorkingSound, Recipe> = {
  // One knock on a small wooden block: inharmonic partials that die faster the higher they are.
  'wood-low': {
    partials: [
      [310, 1],
      [742, 0.22],
      [1180, 0.05],
    ],
    attack: 0.006,
    decay: 0.032,
    seconds: 0.25,
    peak: 0.032,
  },
  'wood-deep': {
    partials: [
      [196, 1],
      [392, 0.4],
      [538, 0.18],
    ],
    attack: 0.008,
    decay: 0.045,
    seconds: 0.3,
    peak: 0.032,
  },
  'drop-soft': {
    partials: [
      [233, 1],
      [466, 0.2],
    ],
    attack: 0.035,
    decay: 0.08,
    seconds: 0.45,
    peak: 0.026,
  },
};

/** A raised-cosine onset avoids the click that would draw attention. */
function onset(time: number, attack: number): number {
  return time < attack ? 0.5 - 0.5 * Math.cos((Math.PI * time) / attack) : 1;
}

/** One quiet working tone. The repeat timing belongs to the player, not to the file. */
export function workingSound(name: WorkingSound, sampleRate = rate): Stereo {
  const { partials, attack, decay, seconds, peak } = recipes[name];
  const frames = Math.round(sampleRate * seconds);
  const mono = new Float64Array(frames);
  let loudest = 0;
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / sampleRate;
    // The release reaches silence, so the end of the file cannot click.
    const release = Math.min(1, (frames - 1 - frame) / (sampleRate * 0.02));
    let value = 0;
    for (const [hertz, level] of partials) {
      const shorter = Math.sqrt(partials[0]![0] / hertz);
      value += level * Math.sin(2 * Math.PI * hertz * time) * Math.exp(-time / (decay * shorter));
    }
    mono[frame] = value * onset(time, attack) * release;
    loudest = Math.max(loudest, Math.abs(mono[frame]!));
  }
  for (let frame = 0; frame < frames; frame++) mono[frame] = (mono[frame]! * peak) / loudest;
  return [mono, mono.slice()];
}

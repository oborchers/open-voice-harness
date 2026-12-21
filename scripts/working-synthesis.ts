/** Original procedural synthesis. MIT. No samples or recordings. */
import { rate, type Stereo } from './earcon-synthesis';

export type WorkingSound = 'breath' | 'drop' | 'ticks' | 'texture';

/** Peaks stay far below the call sounds, which are mastered to about -20 LUFS. */
const peaks: Record<WorkingSound, number> = {
  breath: 0.045,
  drop: 0.06,
  ticks: 0.1,
  texture: 0.045,
};
const seconds: Record<WorkingSound, number> = { breath: 1.2, drop: 0.45, ticks: 0.3, texture: 0.9 };

type Sample = (time: number, noise: number) => number;

/** A seeded generator keeps the noise, and so the committed bytes, reproducible. */
function noiseSource(): () => number {
  let state = 0x2545f491;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x80000000 - 1;
  };
}

/** Two one-pole stages in each direction form a soft band. */
function band(low: number, high: number, sampleRate: number): (input: number) => number {
  const coefficient = (hertz: number) => 1 - Math.exp((-2 * Math.PI * hertz) / sampleRate);
  const upper = coefficient(high);
  const lower = coefficient(low);
  const state = [0, 0, 0, 0];
  return (input) => {
    state[0] = state[0]! + upper * (input - state[0]!);
    state[1] = state[1]! + upper * (state[0] - state[1]!);
    state[2] = state[2]! + lower * (state[1] - state[2]!);
    state[3] = state[3]! + lower * (state[1] - state[2] - state[3]!);
    return state[1] - state[2] - state[3];
  };
}

/** A raised-cosine attack and release without clicks. */
function hump(time: number, attack: number, length: number): number {
  if (time < 0 || time > length) return 0;
  const position = time < attack ? time / attack : 1 - (time - attack) / (length - attack);
  return 0.5 - 0.5 * Math.cos(Math.PI * position);
}

function pluck(time: number, attack: number, decay: number): number {
  if (time < 0) return 0;
  return Math.min(1, time / attack) * Math.exp(-time / decay);
}

const sine = (hertz: number, time: number) => Math.sin(2 * Math.PI * hertz * time);

function voice(name: WorkingSound, sampleRate: number): Sample {
  if (name === 'breath') {
    const air = band(350, 1100, sampleRate);
    return (time, noise) => air(noise) * hump(time, 0.55, 1.15);
  }
  if (name === 'drop')
    return (time) =>
      (sine(233, time) + 0.35 * sine(466, time) + 0.1 * sine(701, time)) *
      pluck(time, 0.012, 0.075);
  if (name === 'ticks') {
    const wood = band(900, 2600, sampleRate);
    return (time, noise) => {
      const tick = (at: number) => pluck(time - at, 0.001, 0.006);
      // The second tick is a little softer and both ring like a small wooden block.
      const strike = tick(0.01) + 0.7 * tick(0.17);
      const body =
        sine(1180, time - 0.01) * tick(0.01) + 0.7 * sine(1040, time - 0.17) * tick(0.17);
      return wood(noise) * strike * 1.6 + body * 0.5;
    };
  }
  return (time) => {
    const partial = (hertz: number, shimmer: number) =>
      sine(hertz, time) * (0.6 + 0.4 * sine(shimmer, time));
    const cluster = partial(523, 7.3) + 0.7 * partial(779, 11.1) + 0.45 * partial(1193, 5.7);
    return cluster * hump(time, 0.3, 0.85);
  };
}

/** One quiet working tone. The repeat timing belongs to the player, not to the file. */
export function workingSound(name: WorkingSound, sampleRate = rate): Stereo {
  const frames = Math.round(sampleRate * seconds[name]);
  const sample = voice(name, sampleRate);
  const noise = noiseSource();
  const mono = new Float64Array(frames);
  let peak = 0;
  for (let frame = 0; frame < frames; frame++) {
    // The release reaches silence, so no phase of the file can click.
    const release = Math.min(1, (frames - 1 - frame) / (sampleRate * 0.02));
    mono[frame] = sample(frame / sampleRate, noise()) * release;
    peak = Math.max(peak, Math.abs(mono[frame]!));
  }
  const scale = peaks[name] / peak;
  for (let frame = 0; frame < frames; frame++) mono[frame] = mono[frame]! * scale;
  return [mono, mono.slice()];
}

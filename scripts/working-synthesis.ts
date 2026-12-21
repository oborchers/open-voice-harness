/** Original procedural synthesis. MIT. No samples or recordings. */
import {
  duration,
  family,
  familyRoom,
  rate,
  renderNote,
  type Stereo,
  type Voice,
} from './earcon-synthesis';

/** `drop` ships. The wooden knocks are alternatives for `profile.earcon_assets`. */
export type WorkingSound = 'drop' | 'wood-low' | 'wood-deep';

/** Peaks stay far below the call sounds, which are mastered to about -20 LUFS. */
const peaks: Record<WorkingSound, number> = { drop: 0.026, 'wood-low': 0.032, 'wood-deep': 0.032 };

/** The voice of the call sounds, darker, shorter and with a slower onset. */
const dropVoice: Voice = {
  ...family.voice,
  attack: 0.035,
  indexPeak: 0.3,
  indexFloor: 0.08,
  cutoffFrom: 2200,
  cutoffTo: 1100,
  decay: 0.08,
};

/** Inharmonic partials that die faster the higher they are sound like a small wooden block. */
const woods = {
  'wood-low': {
    partials: [
      [310, 1],
      [742, 0.22],
      [1180, 0.05],
    ],
    attack: 0.006,
    decay: 0.032,
  },
  'wood-deep': {
    partials: [
      [196, 1],
      [392, 0.4],
      [538, 0.18],
    ],
    attack: 0.008,
    decay: 0.045,
  },
} satisfies Record<string, { partials: [number, number][]; attack: number; decay: number }>;

/** A raised cosine from silence to full level. */
function ramp(position: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, position)));
}

function knock(output: Stereo, name: keyof typeof woods, sampleRate: number): void {
  const { partials, attack, decay } = woods[name];
  for (let frame = 0; frame < output[0].length; frame++) {
    const time = frame / sampleRate;
    let value = 0;
    for (const [hertz, level] of partials) {
      const shorter = Math.sqrt(partials[0]![0] / hertz);
      value += level * Math.sin(2 * Math.PI * hertz * time) * Math.exp(-time / (decay * shorter));
    }
    output[0][frame] = output[1][frame] = value * ramp(time / attack);
  }
}

/** One quiet working tone in the room of the call sounds. The repeat timing belongs to the player. */
export function workingSound(name: WorkingSound, sampleRate = rate): Stereo {
  const frames = Math.round(sampleRate * duration);
  const dry: Stereo = [new Float64Array(frames), new Float64Array(frames)];
  if (name === 'drop')
    // A3, the low fifth of the D-major motif.
    renderNote(
      dry,
      dropVoice,
      { frequency: family.root * 2 ** (-5 / 12), onset: 0, final: true, position: 0 },
      sampleRate,
    );
  else knock(dry, name, sampleRate);
  const audio = familyRoom(dry, sampleRate);
  const loudest = audio.reduce(
    (peak, channel) => channel.reduce((value, sample) => Math.max(value, Math.abs(sample)), peak),
    0,
  );
  // The room tail ends in silence, so the file cannot click.
  return audio.map((channel) =>
    channel.map(
      (sample, frame) =>
        ((sample * peaks[name]) / loudest) * ramp((frames - 1 - frame) / (sampleRate * 0.25)),
    ),
  ) as Stereo;
}

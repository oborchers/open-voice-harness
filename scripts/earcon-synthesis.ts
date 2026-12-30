/** Original procedural synthesis. MIT. No samples or recordings. */
export const rate = 48000;
export const duration = 2.2;
export type Stereo = [Float64Array, Float64Array];
type Motif = {
  id: string;
  title: string;
  root: number;
  start: number[];
  end: number[];
  spacing: number;
  wet: number;
  rt: number;
};
export type Voice = {
  /** Seconds until the note reaches its full level. */
  attack: number;
  id: string;
  title: string;
  description: string;
  ratioFrom: number;
  ratioTo: number;
  secondRatio: number;
  indexPeak: number;
  indexFloor: number;
  indexDecay: number;
  coupling: number;
  detune: number;
  ring: number;
  cutoffFrom: number;
  cutoffTo: number;
  filterDecay: number;
  decay: number;
  movement: number;
};
const motifs: Motif[] = [
  {
    id: 'd-dur-raum',
    title: 'D-Dur, heller Raum',
    root: 293.665,
    start: [0, 7, 16],
    end: [7, 4, 0],
    spacing: 0.07,
    wet: 0.22,
    rt: 1.3,
  },
];
const voices: Voice[] = [
  {
    id: 'seide',
    attack: 0.022,
    title: 'Seide, heller',
    description:
      'Start: Grundton, Quinte, Terz eine Oktave höher. Auflegen: Quinte, Terz, Grundton. Helle Seide-Klangfarbe mit natürlichem Raum, ohne Delay oder Ringmodulation.',
    ratioFrom: 2,
    ratioTo: 2,
    secondRatio: 3.002,
    indexPeak: 0.85,
    indexFloor: 0.2,
    indexDecay: 0.08,
    coupling: 0.15,
    detune: 3,
    ring: 0,
    cutoffFrom: 7800,
    cutoffTo: 3300,
    filterDecay: 0.09,
    decay: 0.115,
    movement: 0.035,
  },
];

type Note = { frequency: number; onset: number; final: boolean; position: number };
/** The voice and the D-major root that every call sound shares. */
export const family = { voice: voices[0]!, root: motifs[0]!.root };

export function renderNote(output: Stereo, voice: Voice, note: Note, sampleRate: number): void {
  for (const unison of [-1, 0, 1]) renderUnison(output, voice, note, unison, sampleRate);
}

function renderUnison(
  output: Stereo,
  voice: Voice,
  note: Note,
  unison: number,
  sampleRate: number,
): void {
  const phases: [number, number, number, number] = [0, 0, 0, 0];
  let low = 0;
  const firstFrame = Math.round(note.onset * sampleRate);
  for (let frame = firstFrame; frame < output[0].length; frame++) {
    const time = (frame - firstFrame) / sampleRate;
    const attack = smooth(time / voice.attack);
    const indexEnvelope = attack * Math.exp(-time / voice.indexDecay);
    const glide = 0;
    const chorus = unison * 0.8 * Math.sin(2 * Math.PI * 0.65 * time);
    const frequency = note.frequency * 2 ** ((unison * voice.detune + chorus + glide) / 1200);
    const ratio = voice.ratioTo + (voice.ratioFrom - voice.ratioTo) * Math.exp(-time / 0.06);
    const increment = (2 * Math.PI * frequency) / sampleRate;
    phases[0] += increment;
    phases[1] += increment * ratio;
    phases[2] += increment * voice.secondRatio;
    phases[3] += increment * 4.013;
    const operator4 = Math.sin(phases[3]);
    const operator3 = Math.sin(phases[2] + voice.coupling * indexEnvelope * operator4);
    const operator2 = Math.sin(phases[1] + voice.coupling * indexEnvelope * operator3);
    const fmIndex = voice.indexFloor + voice.indexPeak * indexEnvelope;
    const carrier = Math.sin(phases[0] + fmIndex * operator2 + 0.16 * indexEnvelope * operator3);
    const gloss = voice.ring * Math.exp(-time / 0.085) * Math.sin(phases[0]) * operator3;
    const upper =
      0.16 * Math.exp(-time / 0.12) * Math.sin(2.003 * phases[0]) +
      0.055 * Math.exp(-time / 0.085) * Math.sin(3 * phases[0]);
    const cutoff =
      voice.cutoffTo +
      (voice.cutoffFrom - voice.cutoffTo) * attack * Math.exp(-time / voice.filterDecay);
    const coefficient = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
    low += coefficient * (carrier + gloss + upper - low);
    const envelope = attack * Math.exp(-time / voice.decay);
    const pan =
      unison * 0.15 + voice.movement * Math.sin(2 * Math.PI * (1.3 * time + note.position / 3));
    const sample = low * envelope * 0.06;
    output[0][frame] = output[0][frame]! + sample * Math.sqrt((1 - pan) / 2);
    output[1][frame] = output[1][frame]! + sample * Math.sqrt((1 + pan) / 2);
  }
}

function synthesize(motif: Motif, voice: Voice, ending: boolean, sampleRate: number): Stereo {
  const frames = Math.round(sampleRate * duration);
  const audio: Stereo = [new Float64Array(frames), new Float64Array(frames)];
  const intervals = ending ? motif.end : motif.start;
  intervals.forEach((interval, position) =>
    renderNote(
      audio,
      voice,
      {
        frequency: motif.root * 2 ** (interval / 12),
        onset: position * motif.spacing,
        final: position === intervals.length - 1,
        position,
      },
      sampleRate,
    ),
  );
  return room(audio, motif.wet, motif.rt, sampleRate);
}

function smooth(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function comb(input: Float64Array, delay: number, rt: number, sampleRate: number): Float64Array {
  const frames = input.length;
  const output = new Float64Array(frames);
  const line = new Float64Array(delay);
  const feedback = 10 ** ((-3 * delay) / (sampleRate * rt));
  let damped = 0;
  for (let frame = 0; frame < frames; frame++) {
    const slot = frame % delay;
    const previous = line[slot]!;
    damped += 0.58 * (previous - damped);
    line[slot] = input[frame]! + damped * feedback;
    output[frame] = previous;
  }
  return output;
}

function allpass(input: Float64Array, delay: number): Float64Array {
  const frames = input.length;
  const output = new Float64Array(frames);
  const line = new Float64Array(delay);
  for (let frame = 0; frame < frames; frame++) {
    const slot = frame % delay;
    const buffered = line[slot]!;
    output[frame] = buffered - 0.5 * input[frame]!;
    line[slot] = input[frame]! + 0.5 * output[frame]!;
  }
  return output;
}

function room(audio: Stereo, wet: number, rt: number, sampleRate: number): Stereo {
  const frames = audio[0].length;
  // The delay taps are specified in frames at the asset's reference rate.
  const delayFrames = (referenceFrames: number) =>
    Math.round((referenceFrames * sampleRate) / rate);
  const mono = Float64Array.from(audio[0], (value, frame) => (value + audio[1][frame]!) / 2);
  return audio.map((dry, channel) => {
    const sum = new Float64Array(frames);
    for (const delay of [1423, 1789, 1999, 2381]) {
      const reflection = comb(mono, delayFrames(delay + channel * 113), rt, sampleRate);
      for (let frame = 0; frame < frames; frame++)
        sum[frame] = sum[frame]! + reflection[frame]! / 2;
    }
    const diffuse = allpass(
      allpass(sum, delayFrames(241 + channel * 14)),
      delayFrames(79 + channel * 10),
    );
    return Float64Array.from(dry, (value, frame) => {
      return (1 - wet) * value + wet * diffuse[frame]!;
    });
  }) as Stereo;
}

/** The natural room of the call sounds. */
export function familyRoom(audio: Stereo, sampleRate = rate): Stereo {
  return room(audio, motifs[0]!.wet, motifs[0]!.rt, sampleRate);
}

/** D4-A4-Fis5 for connection, A4-Fis4-D4 for normal hang-up. */
export function callEarcon(ending: boolean, sampleRate = rate): Stereo {
  return synthesize(motifs[0]!, voices[0]!, ending, sampleRate);
}

type Signal = {
  /** Pairs of semitones above D4 and onset in seconds. */
  notes: [number, number][];
  seconds: number;
  decay: number;
  attack?: number;
  roomMix: number;
  peakDb: number;
};

const signals = {
  dialing: {
    notes: [
      [7, 0],
      [7, 0.14],
      [7, 0.28],
      [7, 0.42],
    ],
    seconds: 2,
    decay: 0.078,
    roomMix: 0.65,
    peakDb: -14,
  },
  lost: {
    notes: [
      [16, 0],
      [11, 0.115],
      [5, 0.305],
    ],
    seconds: 1.8,
    decay: 0.15,
    roomMix: 1,
    peakDb: -11,
  },
  restored: {
    notes: [
      [5, 0],
      [7, 0.085],
      [11, 0.17],
      [12, 0.34],
    ],
    seconds: 1.7,
    decay: 0.145,
    roomMix: 0.95,
    peakDb: -9,
  },
  standby: {
    notes: [
      [4, 0],
      [0, 0.145],
      [0, 0.32],
    ],
    seconds: 1.25,
    decay: 0.082,
    attack: 0.032,
    roomMix: 0.42,
    peakDb: -14,
  },
  wake: {
    notes: [
      [0, 0],
      [7, 0.158],
    ],
    seconds: 1.15,
    decay: 0.148,
    attack: 0.026,
    roomMix: 0.55,
    peakDb: -14,
  },
  done: {
    notes: [
      [7, 0],
      [12, 0.09],
    ],
    seconds: 0.68,
    decay: 0.056,
    attack: 0.016,
    roomMix: 0.28,
    peakDb: -20,
  },
} satisfies Record<string, Signal>;

/** Keep the relative levels of the signals. The tail reaches zero even at the dialing loop seam. */
function mixSignal(dry: Stereo, signal: Signal, sampleRate: number): Stereo {
  const audio = familyRoom(dry, sampleRate);
  let peak = 0;
  audio.forEach((channel, side) => {
    for (let i = 0; i < channel.length; i++) {
      const fade = smooth((channel.length - i - 1) / (0.18 * sampleRate));
      const mixed = dry[side]![i]! * (1 - signal.roomMix) + channel[i]! * signal.roomMix;
      channel[i] = mixed * fade;
      peak = Math.max(peak, Math.abs(channel[i]!));
    }
  });
  const gain = 10 ** (signal.peakDb / 20) / peak;
  for (const channel of audio) {
    for (let i = 0; i < channel.length; i++) channel[i] = channel[i]! * gain;
  }
  return audio;
}

export function earcon(name: keyof typeof signals, sampleRate = rate): Stereo {
  const signal: Signal = signals[name];
  const frames = Math.round(sampleRate * signal.seconds);
  const dry: Stereo = [new Float64Array(frames), new Float64Array(frames)];
  const voice = {
    ...family.voice,
    attack: signal.attack ?? family.voice.attack,
    decay: signal.decay,
  };
  signal.notes.forEach(([interval, onset], position) => {
    renderNote(
      dry,
      voice,
      {
        frequency: family.root * 2 ** (interval / 12),
        onset,
        position,
        final: position === signal.notes.length - 1,
      },
      sampleRate,
    );
  });
  return mixSignal(dry, signal, sampleRate);
}

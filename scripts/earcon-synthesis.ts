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

export type EarconName = 'ready' | 'ended' | 'dialing' | 'lost' | 'restored' | 'standby' | 'wake';

/** Selected Seide motifs. Dialing is a steady-state two-second loop. */
export function earcon(name: EarconName, sampleRate = rate): Stereo {
  if (name === 'ready' || name === 'ended') return callEarcon(name === 'ended', sampleRate);
  const looping = name === 'dialing';
  const notes = {
    dialing: [7, 7, 7, 7],
    lost: [-1, 5],
    restored: [0, 4],
    standby: [0, -5],
    wake: [-5, 0],
  }[name];
  const seconds = looping ? 12 : name === 'lost' || name === 'restored' ? 2.6 : duration;
  const audio: Stereo = [
    new Float64Array(sampleRate * seconds),
    new Float64Array(sampleRate * seconds),
  ];
  const warning = name === 'lost' || name === 'restored';
  const voice = { ...voices[0]!, decay: looping ? 0.095 : warning ? 0.2 : 0.115 };
  for (let group = 0; group < (looping ? 6 : 1); group++) {
    notes.forEach((interval, position) =>
      renderNote(
        audio,
        voice,
        {
          frequency: motifs[0]!.root * 2 ** (interval / 12),
          onset: group * 2 + position * (looping ? 0.14 : 0.07),
          final: position === notes.length - 1,
          position,
        },
        sampleRate,
      ),
    );
  }
  if (looping) echo(audio, sampleRate);
  const rendered = room(
    audio,
    looping ? 0.28 : warning ? 0.32 : 0.22,
    warning ? 1.6 : 1.3,
    sampleRate,
  );
  return looping
    ? (rendered.map((channel) => channel.slice(6 * sampleRate, 8 * sampleRate)) as Stereo)
    : rendered;
}

/** Intervals above the root, played upwards: A4 and D5. */
const doneNotes = [7, 12];
const doneSpacing = 0.09;
const doneSeconds = 1.2;
/** -20 dBFS, well above the single low working tone at -32 dBFS. */
const donePeak = 0.1;

/** The short sound for something passed on, in the voice and room of the call sounds. */
export function doneSound(sampleRate = rate): Stereo {
  const frames = Math.round(sampleRate * doneSeconds);
  const dry: Stereo = [new Float64Array(frames), new Float64Array(frames)];
  doneNotes.forEach((interval, position) =>
    renderNote(
      dry,
      { ...family.voice, decay: 0.08 },
      {
        frequency: family.root * 2 ** (interval / 12),
        onset: position * doneSpacing,
        final: position === doneNotes.length - 1,
        position,
      },
      sampleRate,
    ),
  );
  const audio = familyRoom(dry, sampleRate);
  const loudest = audio.reduce(
    (peak, channel) => channel.reduce((value, sample) => Math.max(value, Math.abs(sample)), peak),
    0,
  );
  // The room tail ends in silence, so the file cannot click.
  return audio.map((channel) =>
    channel.map(
      (sample, frame) =>
        ((sample * donePeak) / loudest) * smooth((frames - 1 - frame) / (sampleRate * 0.25)),
    ),
  ) as Stereo;
}

function echo(audio: Stereo, sampleRate: number): void {
  const dry = audio.map((channel) => channel.slice());
  for (let tap = 1; tap <= 5; tap++) {
    const shift = Math.round(sampleRate * 0.115 * tap);
    const gain = 0.46 ** tap;
    for (let channel = 0; channel < 2; channel++) {
      const source = dry[(channel + tap) % 2]!;
      for (let frame = shift; frame < audio[0].length; frame++)
        audio[channel]![frame] = audio[channel]![frame]! + source[frame - shift]! * gain;
    }
  }
}

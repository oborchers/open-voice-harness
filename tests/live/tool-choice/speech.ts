/**
 * What the caller says, as recordings for the probe's microphone. macOS makes them with `say` at
 * the start of a run. Anywhere else, or for an own voice, they come from a folder. Nothing binary
 * is stored in the repository.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pcmWave } from '../pcm-wave';
import { spokenText, type Utterance } from './cases';

export const inputModes = ['speech', 'typed'] as const;
export type InputMode = (typeof inputModes)[number];

const voices = { de: 'Anna', en: 'Samantha' } as const;

/** Writes one recording. Replaceable, so a test needs no speech synthesis. */
type Speak = (command: string[]) => Promise<number>;
const run: Speak = (command) => Bun.spawn(command, { stdout: 'ignore', stderr: 'inherit' }).exited;

export interface RecordingSource {
  /** A folder with one `<id>.wav` per utterance, 24 kHz mono PCM16. */
  folder?: string;
  platform?: NodeJS.Platform;
  run?: Speak;
}

async function synthesize(utterance: Utterance, folder: string, speak: Speak) {
  const path = join(folder, `${utterance.id}.wav`);
  const status = await speak([
    'say',
    ...['-v', voices[utterance.language], '-o', path],
    ...['--file-format=WAVE', '--data-format=LEI16@24000', spokenText(utterance)],
  ]);
  if (status !== 0) throw new Error(`say failed with status ${status} for ${utterance.id}`);
  return path;
}

/** All recordings of a run, read before anything is paid. */
export async function prepareRecordings(
  utterances: Utterance[],
  { folder, platform = process.platform, run: speak = run }: RecordingSource = {},
): Promise<(utterance: Utterance) => Int16Array> {
  if (!folder && platform !== 'darwin')
    throw new Error(
      `Spoken input needs the macOS command say. Elsewhere pass --recordings <folder> with ` +
        `24 kHz mono PCM16 files named ${utterances.map(({ id }) => `${id}.wav`).join(', ')}, ` +
        `or use --input typed.`,
    );
  const missing = folder
    ? utterances.filter(({ id }) => !existsSync(join(folder, `${id}.wav`)))
    : [];
  if (missing.length)
    throw new Error(`No recording for ${missing.map(({ id }) => id).join(', ')} in ${folder}`);
  // Each process has its own folder, so parallel runs do not disturb each other.
  const made = folder ? undefined : mkdtempSync(join(tmpdir(), 'ovh-tool-choice-voice-'));
  const recorded = new Map<string, Int16Array>();
  try {
    for (const utterance of utterances) {
      const path = made
        ? await synthesize(utterance, made, speak)
        : join(folder!, `${utterance.id}.wav`);
      recorded.set(utterance.id, await pcmWave(path));
    }
  } finally {
    if (made) rmSync(made, { recursive: true, force: true });
  }
  return ({ id }) => {
    const samples = recorded.get(id);
    if (!samples) throw new Error(`No recording was prepared for ${id}`);
    return samples;
  };
}

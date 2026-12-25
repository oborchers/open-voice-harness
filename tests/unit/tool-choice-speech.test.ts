import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { probeCases } from '../live/tool-choice/cases';
import { prepareRecordings } from '../live/tool-choice/speech';

/** A 24 kHz mono PCM16 file, as `say` writes it. */
function pcm16Wave(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const label = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return bytes;
}

const [german, english] = [probeCases[4]!, probeCases[1]!];

test('records every request with a voice of its language and removes the files', async () => {
  const commands: string[][] = [];
  const recording = await prepareRecordings([german, english], {
    platform: 'darwin',
    run: (command) => {
      commands.push(command);
      writeFileSync(command[4]!, pcm16Wave(new Int16Array([commands.length, 0])));
      return Promise.resolve(0);
    },
  });
  expect(Array.from(recording(german))).toEqual([1, 0]);
  expect(Array.from(recording(english))).toEqual([2, 0]);
  expect(commands.map((command) => [command[2], command.at(-1)])).toEqual([
    ['Anna', 'Wo ist die Sendung S H, 4 8 2 1, gerade?'],
    ['Samantha', 'Ask the session called Codex Review which version is running.'],
  ]);
  expect(existsSync(dirname(commands[0]![4]!))).toBe(false);
});

test('a failed synthesis stops the run', async () => {
  const failed = await prepareRecordings([german], {
    platform: 'darwin',
    run: () => Promise.resolve(1),
  }).catch(String);
  expect(failed).toBe('Error: say failed with status 1 for catalog-de');
});

test('reads own recordings from a folder, on any system', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-recordings-'));
  try {
    writeFileSync(join(folder, 'catalog-de.wav'), pcm16Wave(new Int16Array([7])));
    const recording = await prepareRecordings([german], { folder, platform: 'linux' });
    expect(Array.from(recording(german))).toEqual([7]);
    const missing = await prepareRecordings([german, english], { folder }).catch(String);
    expect(missing).toBe(`Error: No recording for session-en in ${folder}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('says on other systems what spoken input needs', async () => {
  const refused = await prepareRecordings([german], { platform: 'linux' }).catch(String);
  expect(refused).toContain('--recordings <folder>');
  expect(refused).toContain('catalog-de.wav');
  expect(refused).toContain('--input typed');
});

/** Regenerate the original MIT call earcons. Requires Bun 1.4.5 and FFmpeg 9.0.2. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { earcon, rate } from './earcon-synthesis';
type Stereo = [Float64Array, Float64Array];

function wav(audio: Stereo): Uint8Array {
  const count = audio[0].length;
  const bytes = new Uint8Array(44 + count * 4);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, value: string) =>
    bytes.set(new TextEncoder().encode(value), offset);
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 4, true);
  for (let frame = 0; frame < count; frame++) {
    for (let channel = 0; channel < 2; channel++) {
      const sample = audio[channel]![frame]!;
      if (Math.abs(sample) > 1) throw new Error('Unmastered signal clipped');
      view.setInt16(44 + frame * 4 + channel * 2, Math.round(sample * 32767), true);
    }
  }
  return bytes;
}

async function ffmpeg(args: string[]): Promise<string> {
  const child = Bun.spawn(['ffmpeg', '-hide_banner', '-nostdin', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error(`ffmpeg failed (${status}): ${stderr}`);
  return stdout + stderr;
}

type Loudness = {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
};
function measurement(log: string): Loudness {
  const json = log.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0];
  if (!json) throw new Error('Loudness measurement missing');
  return JSON.parse(json) as Loudness;
}

const toneFilter =
  'highpass=f=70,lowpass=f=11000,acompressor=threshold=0.1:ratio=1.5:attack=10:release=90:knee=2.8:makeup=1';
async function master(source: string, target: string): Promise<Loudness> {
  const settings = 'loudnorm=I=-20:TP=-1.2:LRA=7';
  const scan = measurement(
    await ffmpeg([
      '-i',
      source,
      '-af',
      `${toneFilter},${settings}:print_format=json`,
      '-f',
      'null',
      '-',
    ]),
  );
  const measured = `:measured_I=${scan.input_i}:measured_TP=${scan.input_tp}:measured_LRA=${scan.input_lra}:measured_thresh=${scan.input_thresh}:offset=${scan.target_offset}:linear=true`;
  const filters = `${toneFilter},${settings}${measured},aresample=48000,alimiter=limit=0.891250938:level=false:latency=true`;
  await ffmpeg([
    '-y',
    '-i',
    source,
    '-af',
    filters,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-c:a',
    'pcm_s16le',
    '-fflags',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    target,
  ]);
  let actual = measurement(
    await ffmpeg(['-i', target, '-af', `${settings}:print_format=json`, '-f', 'null', '-']),
  );
  if (!Number.isFinite(Number(actual.input_i))) throw new Error('Invalid loudness measurement');
  const gain = -20 - Number(actual.input_i);
  if (Math.abs(gain) > 0.1) {
    const leveled = source.replace(/\.wav$/, '.leveled.wav');
    await ffmpeg([
      '-y',
      '-i',
      target,
      '-af',
      `volume=${gain}dB,alimiter=limit=0.891250938:level=false:latency=true`,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      '-fflags',
      '+bitexact',
      '-flags:a',
      '+bitexact',
      leveled,
    ]);
    await Bun.write(target, await Bun.file(leveled).bytes());
    actual = measurement(
      await ffmpeg(['-i', target, '-af', `${settings}:print_format=json`, '-f', 'null', '-']),
    );
  }
  if (
    !Number.isFinite(Number(actual.input_i)) ||
    !Number.isFinite(Number(actual.input_tp)) ||
    Math.abs(Number(actual.input_i) + 20) > 0.2 ||
    Number(actual.input_tp) > -1
  ) {
    throw new Error(`Master outside target: ${JSON.stringify(actual)}`);
  }
  return actual;
}

async function main(): Promise<void> {
  const output = Bun.argv[2] ?? 'apps/web/earcons';
  mkdirSync(output, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), 'ovh-earcons-'));
  try {
    for (const name of [
      'ready',
      'ended',
      'dialing',
      'lost',
      'restored',
      'standby',
      'wake',
    ] as const) {
      const raw = join(temporary, `${name}.wav`);
      await Bun.write(raw, wav(earcon(name)));
      const actual = await master(raw, join(output, `${name}.wav`));
      console.log(`${name}: ${actual.input_i} LUFS, ${actual.input_tp} dBTP`);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();

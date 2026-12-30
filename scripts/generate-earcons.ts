/** Regenerate the original MIT call earcons. Requires Bun 1.4.5 and FFmpeg 9.0.2. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doneSound, earcon } from './earcon-synthesis';
import { wav } from './wav';
import { workingSound } from './working-synthesis';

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
    // The working tone and the done sound keep their own levels. Loudness mastering would raise them.
    await Bun.write(join(output, 'working.wav'), wav(workingSound('drop')));
    await Bun.write(join(output, 'done.wav'), wav(doneSound()));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();

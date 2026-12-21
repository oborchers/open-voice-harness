/** Listening samples of the working tone candidates, spaced as the call repeats them. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { workingDelayMs, workingGapMs } from '../apps/web/audio/working-schedule';
import { rate, type Stereo } from './earcon-synthesis';
import { workingSound } from './working-synthesis';
import { wav } from './wav';

const previewSeconds = 20;

function preview(tone: Stereo): Stereo {
  const frames = rate * previewSeconds;
  const audio: Stereo = [new Float64Array(frames), new Float64Array(frames)];
  let elapsed = workingDelayMs;
  while (elapsed < previewSeconds * 1000) {
    const start = Math.round((elapsed / 1000) * rate);
    tone.forEach((channel, index) =>
      audio[index]!.set(channel.subarray(0, Math.max(0, frames - start)), start),
    );
    const gap = workingGapMs(elapsed);
    if (gap === undefined) break;
    elapsed += gap;
  }
  return audio;
}

async function main(): Promise<void> {
  const output = Bun.argv[2];
  if (!output) throw new Error('Pass an output directory');
  mkdirSync(output, { recursive: true });
  for (const name of ['drop', 'wood-low', 'wood-deep'] as const) {
    const tone = workingSound(name);
    const path = join(output, `final-${name}.wav`);
    await Bun.write(path, wav(preview(tone)));
    console.log(path);
    if (name === 'drop') continue;
    // The single knock, ready for profile.earcon_assets.working.
    const asset = join(output, `asset-${name}.wav`);
    await Bun.write(asset, wav(tone));
    console.log(asset);
  }
}

if (import.meta.main) await main();

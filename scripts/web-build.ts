import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { webSourceVersion, webFileVersion } from '../packages/server/src/platform/web-build';
import manifest from '../apps/web/assets.lock.json';
import { licenseAllowed } from './supply';

export async function voiceAssets(): Promise<void> {
  for (const asset of manifest) {
    const root = asset.package ? `apps/web/node_modules/${asset.package}` : 'apps/web';
    const version = asset.package
      ? ((await Bun.file(`${root}/package.json`).json()) as { version: string }).version
      : asset.version;
    if (asset.license && !licenseAllowed(asset.license))
      throw new Error(`Disallowed voice asset license: ${asset.target}`);
    const bytes = await Bun.file(`${root}/${asset.source}`).bytes();
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (version !== asset.version || hash !== asset.sha256)
      throw new Error(`Voice asset differs: ${asset.target}`);
    const target = `dist/web/${asset.target}`;
    mkdirSync(dirname(target), { recursive: true });
    await Bun.write(target, bytes);
  }
  await Bun.write('dist/web/ASSET-LICENSES.txt', Bun.file('apps/web/ASSET-LICENSES.txt'));
  await Bun.write('dist/web/index.html', Bun.file('apps/web/index.html'));
}
function tone(frequencies: number[]): Uint8Array {
  const rate = 24000;
  const count = (rate * frequencies.length) / 10;
  const bytes = new Uint8Array(44 + count * 2);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, text: string) => {
    bytes.set(new TextEncoder().encode(text), offset);
  };
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const position = i % (rate / 10);
    const envelope = Math.min(1, position / 120, (rate / 10 - position) / 120);
    const frequency = frequencies[Math.floor(i / (rate / 10))]!;
    view.setInt16(
      44 + i * 2,
      Math.sin((i * 2 * Math.PI * frequency) / rate) * 5000 * envelope,
      true,
    );
  }
  return bytes;
}
export async function stockEarcons(root = 'dist/web'): Promise<void> {
  mkdirSync(`${root}/earcons`, { recursive: true });
  for (const [name, frequencies] of Object.entries({
    ready: [660, 880],
    lost: [440, 220],
    restored: [440, 660],
    standby: [440],
    wake: [880],
  }))
    await Bun.write(`${root}/earcons/${name}.wav`, tone(frequencies));
}
if (import.meta.main) {
  await voiceAssets();
  await stockEarcons();
  const metadata = (await Bun.file('dist/web/meta.json').json()) as Record<string, unknown>;
  await Bun.write(
    'dist/web/meta.json',
    JSON.stringify({
      ...metadata,
      sourceVersion: webSourceVersion(process.cwd()),
      fileVersion: webFileVersion('dist/web'),
    }),
  );
}

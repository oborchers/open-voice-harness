import { createHash } from 'node:crypto';
import tailwind from 'bun-plugin-tailwind';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  installAssets,
  compressedVoiceAssets,
  webSourceVersion,
  webFileVersion,
} from '../packages/server/src/platform/web-build';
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
    if (compressedVoiceAssets.has(asset.target))
      await Bun.write(`${target}.gz`, Bun.gzipSync(bytes));
  }
  await Bun.write('dist/web/ASSET-LICENSES.txt', Bun.file('apps/web/ASSET-LICENSES.txt'));
  await Bun.write('dist/web/index.html', Bun.file('apps/web/index.html'));
  mkdirSync('dist/web/icons', { recursive: true });
  for (const asset of installAssets)
    await Bun.write(`dist/web/${asset}`, Bun.file(`apps/web/${asset}`));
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
    lost: [440, 220],
    restored: [440, 660],
    standby: [440],
    wake: [880],
  }))
    await Bun.write(`${root}/earcons/${name}.wav`, tone(frequencies));
}
type Inputs = Record<string, unknown>;

/** The page (React, Tailwind) is minified; the audio worklet is bundled as it is. */
export async function bundleClient(outdir = 'dist/web'): Promise<{ inputs: Inputs }> {
  const page = await Bun.build({
    entrypoints: ['apps/web/client.ts', 'apps/web/client.css'],
    root: 'apps/web',
    outdir,
    target: 'browser',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [tailwind],
    metafile: true,
  });
  const worklet = await Bun.build({
    entrypoints: ['apps/web/worklet.ts'],
    root: 'apps/web',
    outdir,
    target: 'browser',
    metafile: true,
  });
  return { inputs: { ...page.metafile?.inputs, ...worklet.metafile?.inputs } };
}
/** Licences require their text to travel with the bundled code. */
export async function bundledNotices(inputs: string[]): Promise<string> {
  const roots = new Set<string>();
  for (const input of inputs) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/@.][^/]*)\//.exec(input);
    if (match) roots.add(match[1]!);
  }
  const notices = new Map<string, string>();
  for (const root of roots) {
    const manifest = (await Bun.file(`${root}/package.json`).json()) as {
      name: string;
      version: string;
      license?: string;
    };
    if (!licenseAllowed(manifest.license))
      throw new Error(`Disallowed bundled license: ${manifest.name}`);
    const file = [...new Bun.Glob('{LICENSE,LICENCE,license}*').scanSync(root)].sort()[0];
    const body = file ? (await Bun.file(`${root}/${file}`).text()).trim() : manifest.license!;
    notices.set(
      `${manifest.name}@${manifest.version}`,
      `${manifest.name} ${manifest.version} (${manifest.license})\n\n${body}\n`,
    );
  }
  return [...notices.keys()]
    .sort()
    .map((key) => notices.get(key)!)
    .join('\n');
}
if (import.meta.main) {
  const metadata = await bundleClient();
  await voiceAssets();
  await stockEarcons();
  const notices = await bundledNotices(Object.keys(metadata.inputs));
  const assets = await Bun.file('apps/web/ASSET-LICENSES.txt').text();
  await Bun.write('dist/web/ASSET-LICENSES.txt', `${assets}\nBundled packages\n\n${notices}`);
  await Bun.write(
    'dist/web/meta.json',
    JSON.stringify({
      ...metadata,
      sourceVersion: webSourceVersion(process.cwd()),
      fileVersion: webFileVersion('dist/web'),
    }),
  );
}

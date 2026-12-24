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

/** pdf.js with what it loads while it draws: image decoders and the standard fonts. */
async function pdfAssets(root: string): Promise<void> {
  const source = 'apps/web/node_modules/pdfjs-dist';
  const files = [
    'legacy/build/pdf.min.mjs',
    'legacy/build/pdf.worker.min.mjs',
    ...['jbig2', 'openjpeg', 'qcms_bg'].map((name) => `wasm/${name}.wasm`),
    ...new Bun.Glob('standard_fonts/*').scanSync(source),
    // Their licence texts travel with them.
    'LICENSE',
    ...new Bun.Glob('wasm/LICENSE_*').scanSync(source),
  ];
  for (const file of files) {
    const target = file.replace(/^legacy\/build\//, '');
    const bytes = await Bun.file(`${source}/${file}`).bytes();
    mkdirSync(dirname(`${root}/pdf/${target}`), { recursive: true });
    await Bun.write(`${root}/pdf/${target}`, bytes);
    if (compressedVoiceAssets.has(`pdf/${target}`))
      await Bun.write(`${root}/pdf/${target}.gz`, Bun.gzipSync(bytes));
  }
}

export async function voiceAssets(root = 'dist/web'): Promise<void> {
  await pdfAssets(root);
  for (const asset of manifest) {
    const sourceRoot = asset.package ? `apps/web/node_modules/${asset.package}` : 'apps/web';
    const version = asset.package
      ? ((await Bun.file(`${sourceRoot}/package.json`).json()) as { version: string }).version
      : asset.version;
    if (asset.license && !licenseAllowed(asset.license))
      throw new Error(`Disallowed voice asset license: ${asset.target}`);
    const bytes = await Bun.file(`${sourceRoot}/${asset.source}`).bytes();
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (version !== asset.version || hash !== asset.sha256)
      throw new Error(`Voice asset differs: ${asset.target}`);
    const target = `${root}/${asset.target}`;
    mkdirSync(dirname(target), { recursive: true });
    await Bun.write(target, bytes);
    if (compressedVoiceAssets.has(asset.target))
      await Bun.write(`${target}.gz`, Bun.gzipSync(bytes));
  }
  await Bun.write(`${root}/ASSET-LICENSES.txt`, Bun.file('apps/web/ASSET-LICENSES.txt'));
  const prefix = `/assets/${webSourceVersion(process.cwd())}/`;
  const page = await Bun.file('apps/web/index.html').text();
  await Bun.write(`${root}/index.html`, page.replaceAll(/(href|src)="\/(?!\/)/g, `$1="${prefix}`));
  mkdirSync(`${root}/icons`, { recursive: true });
  for (const asset of installAssets)
    await Bun.write(
      `${root}/${asset}`,
      asset === 'manifest.webmanifest'
        ? (await Bun.file(`apps/web/${asset}`).text()).replaceAll('/icons/', `${prefix}icons/`)
        : Bun.file(`apps/web/${asset}`),
    );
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
    define: {
      'process.env.NODE_ENV': '"production"',
      OVH_ASSET_BASE: JSON.stringify(`/assets/${webSourceVersion(process.cwd())}`),
    },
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

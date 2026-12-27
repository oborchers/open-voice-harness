import { createHash } from 'node:crypto';
import { cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { run } from './run';
import { assertWebBuild, installAssets } from '../packages/server/src/platform/web-build';

export const targets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const;
export type DistributionTarget = (typeof targets)[number];

export function nativeTarget(): DistributionTarget {
  const target = `${process.platform}-${process.arch}`;
  if (!targets.includes(target as DistributionTarget))
    throw new Error(`Unsupported host: ${target}`);
  return target as DistributionTarget;
}

/** Leave out macOS file attributes. GNU tar on Linux warns about each one while unpacking. */
export function writeArchive(archive: string, directory: string, files: string[]): void {
  run(['tar', '--no-xattrs', '-czf', archive, '-C', directory, ...files], {
    env: { COPYFILE_DISABLE: '1' },
  });
}

export async function distribution(
  target: DistributionTarget,
  { output = resolve('dist/distribution'), tag = Bun.env.OVH_RELEASE_TAG } = {},
): Promise<string> {
  if (tag && !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))
    throw new Error('OVH_RELEASE_TAG must be a stable vMAJOR.MINOR.PATCH version');
  assertWebBuild({ directory: resolve('dist/web'), source: process.cwd() });
  const directory = resolve(output, target);
  mkdirSync(directory, { recursive: true });
  const stamp = (await Bun.file('dist/web/meta.json').json()) as {
    sourceVersion: string;
    fileVersion: string;
  };
  run(
    [
      'bun',
      'build',
      resolve('apps/cli/index.ts'),
      // Named relative to the checkout, so the executable finds it under the same path.
      resolve('packages/server/src/platform/document-text-worker.ts'),
      '--root',
      resolve('.'),
      '--compile',
      '--define',
      `OVH_WEB_BUILD=${JSON.stringify(stamp.sourceVersion)}`,
      '--define',
      `OVH_INSTALLER_SCRIPT=${JSON.stringify(await Bun.file('install/ovh-installer.sh').text())}`,
      ...(tag ? ['--define', `OVH_RELEASE_VERSION=${JSON.stringify(tag.slice(1))}`] : []),
      `--target=bun-${target}${target.endsWith('x64') ? '-baseline' : ''}`,
      '--minify',
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      '--outfile',
      `${directory}/ovh`,
    ],
    { cwd: directory },
  );
  cpSync('dist/web', `${directory}/web`, { recursive: true });
  await Bun.write(
    `${directory}/web/meta.json`,
    JSON.stringify({ sourceVersion: stamp.sourceVersion, fileVersion: stamp.fileVersion }),
  );
  // PDF fonts of some languages need these maps before their text can be read.
  const pdf = createRequire(resolve('packages/server/package.json')).resolve(
    'pdfjs-dist/package.json',
  );
  cpSync(join(dirname(pdf), 'cmaps'), `${directory}/web/cmaps`, { recursive: true });
  const files = [
    'ovh',
    'web/index.html',
    ...installAssets.map((asset) => `web/${asset}`),
    'web/meta.json',
    'web/client.js',
    'web/client.css',
    'web/worklet.js',
    'web/ASSET-LICENSES.txt',
  ];
  for (const pattern of ['web/vad/*', 'web/ort/*', 'web/pdf/**', 'web/earcons/*', 'web/cmaps/*'])
    files.push(...new Bun.Glob(pattern).scanSync(directory));
  const archive = resolve(output, `ovh-${target}.tar.gz`);
  writeArchive(archive, directory, files);
  const hash = createHash('sha256')
    .update(await Bun.file(archive).bytes())
    .digest('hex');
  await Bun.write(`${archive}.sha256`, `${hash}  ovh-${target}.tar.gz\n`);
  return archive;
}

if (import.meta.main) {
  const requested = process.argv[2] ?? '--target=all';
  if (process.argv.length > 3 || !requested.startsWith('--target='))
    throw new Error(
      'Usage: bun run build:distribution [--target=all|native|darwin-arm64|darwin-x64|linux-x64|linux-arm64]',
    );
  const value = requested.slice('--target='.length);
  const selected = value === 'all' ? targets : value === 'native' ? [nativeTarget()] : [value];
  for (const target of selected) {
    if (!targets.includes(target as DistributionTarget))
      throw new Error(`Unsupported target: ${target}`);
    console.log(await distribution(target as DistributionTarget));
  }
}

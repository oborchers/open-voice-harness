import { createHash } from 'node:crypto';
import { cpSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from './run';

export const targets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const;
export type DistributionTarget = (typeof targets)[number];

export function nativeTarget(): DistributionTarget {
  const target = `${process.platform}-${process.arch}`;
  if (!targets.includes(target as DistributionTarget))
    throw new Error(`Unsupported host: ${target}`);
  return target as DistributionTarget;
}

export async function distribution(target: DistributionTarget): Promise<string> {
  const directory = resolve(`dist/distribution/${target}`);
  mkdirSync(directory, { recursive: true });
  run(
    [
      'bun',
      'build',
      resolve('apps/cli/index.ts'),
      '--compile',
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
  // Build metadata contains source paths and is not part of the installed surface.
  const files = [
    'ovh',
    'web/index.html',
    'web/client.js',
    'web/worklet.js',
    'web/ASSET-LICENSES.txt',
  ];
  for (const pattern of ['web/vad/*', 'web/ort/*', 'web/earcons/*'])
    files.push(...new Bun.Glob(pattern).scanSync(directory));
  const archive = resolve(`dist/distribution/ovh-${target}.tar.gz`);
  run(['tar', '-czf', archive, '-C', directory, ...files]);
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

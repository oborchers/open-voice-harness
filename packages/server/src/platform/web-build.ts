import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const OVH_WEB_BUILD: string | undefined;

/** Content identity, including uncommitted edits, rather than a Git revision. */
export function webSourceVersion(root: string): string {
  const paths = [
    'schemas/runtime.json',
    'bun.lock',
    'scripts/web-build.ts',
    ...new Bun.Glob('apps/web/**').scanSync({ cwd: root, onlyFiles: true }),
    ...new Bun.Glob('packages/core/src/contracts/**').scanSync({ cwd: root, onlyFiles: true }),
  ].filter((path) => !path.includes('/node_modules/'));
  const hash = createHash('sha256');
  for (const path of paths.sort())
    hash
      .update(path)
      .update('\0')
      .update(readFileSync(join(root, path)));
  return hash.digest('hex');
}
export function webRoot(): { directory: string; source?: string } {
  if (typeof OVH_WEB_BUILD === 'undefined') {
    let source = dirname(fileURLToPath(import.meta.url));
    while (source !== parse(source).root) {
      if (existsSync(join(source, 'apps/web/client.ts')))
        return { directory: join(source, 'dist/web'), source };
      source = dirname(source);
    }
  }
  return { directory: join(dirname(realpathSync(process.execPath)), 'web') };
}
export const installAssets = [
  'manifest.webmanifest',
  'icons/ovh-180.png',
  'icons/ovh-192.png',
  'icons/ovh-512.png',
] as const;

export const compressedVoiceAssets = new Set([
  'vad/silero_vad_v6.3.onnx',
  'ort/ort-wasm-simd-threaded.wasm',
  'pdf/pdf.min.mjs',
  'pdf/pdf.worker.min.mjs',
]);

export function webFileVersion(directory: string): string {
  const hash = createHash('sha256');
  for (const name of ['client.js', 'client.css', 'worklet.js', 'index.html', ...installAssets])
    hash
      .update(name)
      .update('\0')
      .update(readFileSync(join(directory, name)));
  return hash.digest('hex');
}
export function assertWebBuild(location = webRoot()): void {
  try {
    const stamp = JSON.parse(readFileSync(join(location.directory, 'meta.json'), 'utf8')) as {
      sourceVersion: string;
      fileVersion: string;
    };
    const expected = location.source ? webSourceVersion(location.source) : OVH_WEB_BUILD;
    if (
      !expected ||
      stamp.sourceVersion !== expected ||
      stamp.fileVersion !== webFileVersion(location.directory)
    )
      throw new Error('stamp mismatch');
  } catch {
    throw new Error(
      'Web-Build veraltet, bun run build (native installation: reinstall the matching archive)',
    );
  }
}

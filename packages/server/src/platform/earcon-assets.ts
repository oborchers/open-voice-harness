import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { EffectiveConfig } from '@ovh/core/contracts';
import { absolute } from './runtime';

const maxBytes = 5 * 1024 * 1024;
const stock = /^\/earcons\/(dialing|ready|ended|lost|restored|standby|wake|working|done)\.wav$/;
type Workspace = { home: string; cwd: string; config: EffectiveConfig };

function contains(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Custom assets remain local files, never user-supplied HTTP URLs. */
function readAsset(path: string, workspace: Workspace): Uint8Array {
  const file = realpathSync(absolute(path, workspace.home));
  const roots = [join(workspace.home, 'earcons')];
  if (workspace.config.projectTrusted) roots.push(workspace.cwd);
  if (!roots.some((root) => existsSync(root) && contains(realpathSync(root), file)))
    throw new Error('WAV must be inside the global earcons folder or the trusted project');
  const info = statSync(file);
  if (!info.isFile() || info.size > maxBytes) throw new Error('WAV must be a file up to 5 MiB');
  if (!file.toLowerCase().endsWith('.wav')) throw new Error('Custom earcons require a WAV file');
  const bytes = readFileSync(file);
  if (bytes.length > maxBytes) throw new Error('WAV must be a file up to 5 MiB');
  validateWav(bytes);
  return bytes;
}

function formatAlign(data: DataView, body: number, length: number): number {
  if (length < 16) throw new Error('Invalid PCM WAV format');
  const channels = data.getUint16(body + 2, true);
  const rate = data.getUint32(body + 4, true);
  const align = data.getUint16(body + 12, true);
  if (
    data.getUint16(body, true) !== 1 ||
    ![1, 2].includes(channels) ||
    rate < 8000 ||
    rate > 96000 ||
    data.getUint16(body + 14, true) !== 16 ||
    align !== channels * 2 ||
    data.getUint32(body + 8, true) !== rate * align
  )
    throw new Error('WAV must contain 16-bit mono/stereo PCM at 8 to 96 kHz');
  return align;
}

/** Bounded PCM WAVE chunks, including optional metadata and odd-byte padding. */
function validateWav(bytes: Uint8Array): void {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => new TextDecoder().decode(bytes.subarray(offset, offset + 4));
  const invalid = () => new Error('WAV must contain 16-bit mono/stereo PCM at 8 to 96 kHz');
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw invalid();
  if (data.getUint32(4, true) + 8 !== bytes.length) throw invalid();
  let align = 0;
  let size = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const length = data.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + length > bytes.length) throw invalid();
    if (tag(offset) === 'fmt ') {
      align = formatAlign(data, body, length);
    }
    if (tag(offset) === 'data') size = length;
    offset = body + length + (length % 2);
  }
  if (!align || !size || size % align) throw invalid();
}

/** Only explicitly configured, validated audio is addressable by a fixed slot URL. */
export function configuredEarcons(
  workspace: Workspace,
  warn: (message: string) => void = (message) => console.warn(message),
) {
  const paths: Record<string, string> = {};
  const files = new Map<string, Uint8Array>();
  for (const [name, path] of Object.entries(workspace.config.values.profile.earcon_assets ?? {})) {
    if (!path || stock.test(path)) {
      paths[name] = path;
      continue;
    }
    try {
      const bytes = readAsset(path, workspace);
      const slot = createHash('sha256').update(name).digest('hex');
      const url = `/earcons/custom/${slot}.wav`;
      paths[name] = url;
      files.set(url, bytes);
    } catch (error) {
      const standard = `/earcons/${name}.wav`;
      const fallback = stock.test(standard) ? standard : '';
      paths[name] = fallback;
      warn(
        `Invalid earcon ${name} (${path}): ${(error as Error).message}. ${
          fallback ? `Using stock sound ${fallback}.` : 'Disabled: no stock sound for this name.'
        }`,
      );
    }
  }
  return {
    paths,
    asset(this: void, request: Request): Response | undefined {
      if (request.method !== 'GET') return;
      const bytes = files.get(new URL(request.url).pathname);
      if (!bytes) return;
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'audio/wav',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    },
  };
}

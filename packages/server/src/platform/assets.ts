import { pathToFileURL } from 'node:url';
import { compressedVoiceAssets, webRoot } from './web-build';

function acceptsGzip(request: Request): boolean {
  return (
    request.headers
      .get('accept-encoding')
      ?.split(',')
      .some((entry) => {
        const [encoding, weight] = entry.trim().toLowerCase().split(';');
        return (
          encoding?.trim() === 'gzip' && (weight === undefined || Number(weight.split('=')[1]) > 0)
        );
      }) ?? false
  );
}

async function compressedAsset(request: Request, name: string, directory: URL) {
  if (!compressedVoiceAssets.has(name) || !acceptsGzip(request)) return;
  const file = Bun.file(new URL(`${name}.gz`, directory));
  if (await file.exists()) return file;
}

async function requestedAsset(path: string, directory: URL) {
  const view =
    path === '/' ||
    path === '/canvas' ||
    /^\/settings(\/[a-z-]+)?$/.test(path) ||
    /^\/c\/[A-Za-z0-9_-]{1,64}$/.test(path);
  const versioned = /^\/assets\/([a-f0-9]{64})\/(.+)$/.exec(path);
  if (versioned) {
    const stamp = Bun.file(new URL('meta.json', directory));
    if (!(await stamp.exists())) return undefined;
    const metadata = (await stamp.json()) as { sourceVersion: string };
    if (versioned[2] === 'index.html') return undefined;
    // Open tabs retain the previous build's URLs across a server update.
    // Serve their public dependencies without pinning new bytes to an old cache key.
    return { name: versioned[2]!, versioned: versioned[1] === metadata.sourceVersion };
  }
  return {
    name: view ? 'index.html' : path.slice(1),
    versioned: false,
  };
}

/** A fixed asset surface. No arbitrary file paths are exposed through HTTP. */
export async function webAsset(request: Request, root?: string): Promise<Response | undefined> {
  if (request.method !== 'GET') return undefined;
  const directory = pathToFileURL(`${root ?? webRoot().directory}/`);
  const asset = await requestedAsset(new URL(request.url).pathname, directory);
  if (!asset) return undefined;
  const { name, versioned } = asset;
  if (
    !/^(index\.html|manifest\.webmanifest|icons\/ovh-(180|192|512)\.png|client\.js|client\.css|worklet\.js|ASSET-LICENSES\.txt|vad\/silero_vad_v6\.3\.onnx|ort\/ort-wasm-simd-threaded\.(mjs|wasm)|pdf\/(pdf(\.worker)?\.min\.mjs|wasm\/(jbig2|openjpeg|qcms_bg)\.wasm|standard_fonts\/[A-Za-z-]+\.(pfb|ttf))|earcons\/(dialing|ready|ended|lost|restored|standby|wake|working|done)\.wav)$/.test(
      name,
    )
  )
    return undefined;
  const roots = [directory];
  for (const directory of roots) {
    const file = Bun.file(new URL(name, directory));
    if (await file.exists()) {
      const compressed = await compressedAsset(request, name, directory);
      return new Response(compressed ?? file, {
        headers: {
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'no-store',
          'Content-Type': name === 'manifest.webmanifest' ? 'application/manifest+json' : file.type,
          ...(compressedVoiceAssets.has(name) ? { Vary: 'Accept-Encoding' } : {}),
          ...(compressed ? { 'Content-Encoding': 'gzip' } : {}),
          // Keys are typed into the app, so no other page may frame it. It loads no frame by
          // address, so the frame of an HTML file cannot navigate anywhere.
          ...(name === 'index.html'
            ? {
                'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "frame-ancestors 'none'; frame-src 'none'",
              }
            : {}),
        },
      });
    }
  }
  return new Response('Build voice assets with bun run build', { status: 503 });
}

import { pathToFileURL } from 'node:url';
import { webRoot } from './web-build';
/** A fixed asset surface. No arbitrary file paths are exposed through HTTP. */
export async function webAsset(request: Request, root?: string): Promise<Response | undefined> {
  if (request.method !== 'GET') return undefined;
  const path = new URL(request.url).pathname;
  const view = path === '/' || /^\/settings(\/[a-z-]+)?$/.test(path);
  const name = view ? 'index.html' : path.slice(1);
  if (
    !/^(index\.html|manifest\.webmanifest|icons\/ovh-(180|192|512)\.png|client\.js|client\.css|worklet\.js|ASSET-LICENSES\.txt|vad\/silero_vad_v6\.3\.onnx|ort\/ort-wasm-simd-threaded\.(mjs|wasm)|earcons\/(ready|ended|lost|restored|standby|wake)\.wav)$/.test(
      name,
    )
  )
    return undefined;
  const roots = [pathToFileURL(`${root ?? webRoot().directory}/`)];
  for (const directory of roots) {
    const file = Bun.file(new URL(name, directory));
    if (await file.exists())
      return new Response(file, {
        headers: {
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
          'Content-Type': name === 'manifest.webmanifest' ? 'application/manifest+json' : file.type,
          // Keys are typed into the app, so no other page may frame it.
          ...(name === 'index.html'
            ? { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" }
            : {}),
        },
      });
  }
  return new Response('Build voice assets with bun run build', { status: 503 });
}

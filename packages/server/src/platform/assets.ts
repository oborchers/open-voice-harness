import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
/** A fixed asset surface. No arbitrary file paths are exposed through HTTP. */
export async function webAsset(request: Request, root?: string): Promise<Response | undefined> {
  if (request.method !== 'GET') return undefined;
  const path = new URL(request.url).pathname;
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (
    !/^(index\.html|client\.js|worklet\.js|ASSET-LICENSES\.txt|vad\/silero_vad_v5\.onnx|ort\/ort-wasm-simd-threaded\.(mjs|wasm)|earcons\/(ready|lost|restored|standby|wake)\.wav)$/.test(
      name,
    )
  )
    return undefined;
  const roots = root
    ? [new URL(`file://${root}/`)]
    : [
        new URL('../../../../dist/web/', import.meta.url),
        new URL('./web/', pathToFileURL(realpathSync(process.execPath))),
      ];
  for (const directory of roots) {
    const file = Bun.file(new URL(name, directory));
    if (await file.exists())
      return new Response(file, { headers: { 'X-Content-Type-Options': 'nosniff' } });
  }
  return new Response('Build voice assets with bun run build', { status: 503 });
}

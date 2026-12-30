declare const OVH_ASSET_BASE: string | undefined;

/** Only shipped public assets are versioned. User-uploaded sounds keep their own route. */
export function assetURL(path: string): string {
  const stock =
    /^\/(worklet\.js|vad\/silero_vad_v6\.3\.onnx|ort\/|ort\/ort-wasm-simd-threaded\.(mjs|wasm)|earcons\/(dialing|ready|ended|lost|restored|standby|wake|working|done)\.wav)$/.test(
      path,
    );
  return stock && typeof OVH_ASSET_BASE !== 'undefined' ? `${OVH_ASSET_BASE}${path}` : path;
}

export async function audioAsset(path: string): Promise<ArrayBuffer> {
  const response = await fetch(assetURL(path));
  if (!response.ok) throw new Error('Audio asset unavailable');
  return response.arrayBuffer();
}

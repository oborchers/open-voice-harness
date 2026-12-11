import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webAsset } from '../../packages/server/src/platform/assets';

test('static surface serves exact local bytes and refuses arbitrary paths or missing builds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-assets-'));
  try {
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Voice client</title>');
    writeFileSync(join(root, 'client.js'), 'export const ready = true;');
    const request = (path: string, method = 'GET') =>
      new Request(`http://localhost${path}`, { method });
    const page = await webAsset(request('/'), root);
    expect(page?.status).toBe(200);
    expect(await page?.text()).toContain('Voice client');
    expect(page?.headers.get('x-content-type-options')).toBe('nosniff');
    const client = await webAsset(request('/client.js?v=1'), root);
    expect(await client?.text()).toBe('export const ready = true;');
    expect(client?.headers.get('content-type')).toContain('javascript');
    for (const path of [
      '/worklet.js',
      '/ASSET-LICENSES.txt',
      '/vad/silero_vad_v5.onnx',
      '/ort/ort-wasm-simd-threaded.wasm',
      '/earcons/ready.wav',
    ])
      expect((await webAsset(request(path), root))?.status).toBe(503);
    for (const path of [
      '/AGENTS.md',
      '/%2e%2e/package.json',
      '/node_modules/model.onnx',
      '/earcons/other.wav',
    ])
      expect(await webAsset(request(path), root)).toBeUndefined();
    expect(await webAsset(request('/', 'POST'), root)).toBeUndefined();
    const normal = await webAsset(request('/ASSET-LICENSES.txt'));
    expect(normal?.status === 200 || normal?.status === 503).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

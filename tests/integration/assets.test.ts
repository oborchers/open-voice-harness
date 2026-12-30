import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { voiceAssets } from '../../scripts/web-build';
import { webAsset } from '../../packages/server/src/platform/assets';
import { browserAssets } from '../../packages/server/src/bootstrap/browser';
import type { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';

test('only current versioned public files are immutable, including with browser authentication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-cache-'));
  const version = 'a'.repeat(64);
  try {
    writeFileSync(join(root, 'meta.json'), JSON.stringify({ sourceVersion: version }));
    writeFileSync(join(root, 'client.js'), 'public build');
    writeFileSync(join(root, 'index.html'), 'current page');
    const request = (path: string) => new Request(`http://localhost${path}`);
    const cached = await webAsset(request(`/assets/${version}/client.js`), root);
    expect(await cached?.text()).toBe('public build');
    expect(cached?.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    for (const path of ['/', '/index.html', '/client.js'])
      expect((await webAsset(request(path), root))?.headers.get('cache-control')).toBe('no-store');
    for (const name of ['index.html', 'meta.json', '../index.html', 'private.json'])
      expect(await webAsset(request(`/assets/${version}/${name}`), root)).toBeUndefined();
    writeFileSync(join(root, 'meta.json'), JSON.stringify({ sourceVersion: 'b'.repeat(64) }));
    writeFileSync(join(root, 'client.js'), 'updated public build');
    const stale = await webAsset(request(`/assets/${version}/client.js`), root);
    expect(await stale?.text()).toBe('updated public build');
    expect(stale?.headers.get('cache-control')).toBe('no-store');
    const auth = {} as BrowserAuth;
    const serve = browserAssets(auth);
    const metadata = (await Bun.file('dist/web/meta.json').json()) as { sourceVersion: string };
    expect(
      (await serve(request(`/assets/${metadata.sourceVersion}/client.js`)))?.headers.get(
        'cache-control',
      ),
    ).toContain('immutable');
    expect((await serve(request('/')))?.headers.get('cache-control')).toBe('no-store');
    for (const name of [
      'worklet.js',
      'vad/silero_vad_v6.3.onnx',
      'ort/ort-wasm-simd-threaded.mjs',
      'ort/ort-wasm-simd-threaded.wasm',
      'earcons/ready.wav',
    ]) {
      const old = await serve(request(`/assets/${version}/${name}`));
      expect(old?.status).toBe(200);
      expect(old?.headers.get('cache-control')).toBe('no-store');
    }
    const custom = browserAssets(auth, () => new Response('private sound'));
    expect((await custom(request('/earcons/custom/sound.wav')))?.headers.get('cache-control')).toBe(
      'no-store',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    expect(page?.headers.get('x-frame-options')).toBe('DENY');
    expect(page?.headers.get('content-security-policy')).toBe(
      "frame-ancestors 'none'; frame-src 'none'",
    );
    for (const path of ['/settings', '/settings/tools', '/settings/api-keys'])
      expect(await (await webAsset(request(path), root))?.text()).toContain('Voice client');
    expect(await webAsset(request('/settings/tools/extra'), root)).toBeUndefined();
    // Any well-formed conversation address gets the app; the app decides what it shows.
    for (const path of ['/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X3', '/c/unknown', '/c/conv_deleted-1'])
      expect(await (await webAsset(request(path), root))?.text()).toContain('Voice client');
    for (const path of ['/c', '/c/', '/c/a/b', '/c/a%2Fb', '/c/' + 'x'.repeat(65)])
      expect(await webAsset(request(path), root)).toBeUndefined();
    const client = await webAsset(request('/client.js?v=1'), root);
    expect(await client?.text()).toBe('export const ready = true;');
    expect(client?.headers.get('content-type')).toContain('javascript');
    for (const path of [
      '/worklet.js',
      '/ASSET-LICENSES.txt',
      '/vad/silero_vad_v6.3.onnx',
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

test('manifest ships all selected stock WAVs unchanged through the static route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-earcons-'));
  try {
    await voiceAssets(root);
    const tones: Uint8Array[] = [];
    for (const name of [
      'dialing',
      'ready',
      'ended',
      'lost',
      'restored',
      'standby',
      'wake',
      'working',
      'done',
    ]) {
      const response = await webAsset(new Request(`http://localhost/earcons/${name}.wav`), root);
      expect(response?.status).toBe(200);
      const bytes = new Uint8Array(await response!.arrayBuffer());
      expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF');
      expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe('WAVE');
      expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(48000);
      expect(bytes).toEqual(await Bun.file(`apps/web/earcons/${name}.wav`).bytes());
      tones.push(bytes);
    }
    expect(tones[0]).not.toEqual(tones[1]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detector assets negotiate compression without changing media type or bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-compressed-'));
  const name = 'ort/ort-wasm-simd-threaded.wasm';
  const request = (encoding: string) =>
    new Request(`http://localhost/${name}`, { headers: { 'Accept-Encoding': encoding } });
  try {
    mkdirSync(join(root, 'ort'));
    const bytes = new Uint8Array([0, 97, 115, 109]);
    writeFileSync(join(root, name), bytes);
    expect((await webAsset(request('gzip'), root))?.headers.has('content-encoding')).toBe(false);
    writeFileSync(join(root, name + '.gz'), Bun.gzipSync(bytes));
    const compressed = (await webAsset(request('br, gzip'), root))!;
    expect(compressed.headers.get('content-type')).toBe('application/wasm');
    expect(compressed.headers.get('vary')).toBe('Accept-Encoding');
    expect(compressed.headers.get('content-encoding')).toBe('gzip');
    expect(Bun.gunzipSync(await compressed.arrayBuffer())).toEqual(bytes);
    for (const encoding of ['br', 'gzip; q=0']) {
      const identity = (await webAsset(request(encoding), root))!;
      expect(identity.headers.has('content-encoding')).toBe(false);
      expect(new Uint8Array(await identity.arrayBuffer())).toEqual(bytes);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

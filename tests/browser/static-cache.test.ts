import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { webAsset } from '../../packages/server/src/platform/assets';

test('opening the same page after an update fetches the new build despite a warm cache', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-update-'));
  const publish = (text: string) => {
    const script = `document.body.textContent = ${JSON.stringify(text)}`;
    const version = createHash('sha256').update(script).digest('hex');
    writeFileSync(join(root, 'client.js'), script);
    writeFileSync(join(root, 'meta.json'), JSON.stringify({ sourceVersion: version }));
    writeFileSync(
      join(root, 'index.html'),
      `<!doctype html><body><script src="/assets/${version}/client.js"></script>`,
    );
    return version;
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) =>
      (await webAsset(request, root)) ?? new Response('Not found', { status: 404 }),
  });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    const first = publish('First build');
    expect((await page.goto(server.url.href))!.headers()['cache-control']).toBe('no-store');
    await page.getByText('First build', { exact: true }).waitFor();
    const second = publish('Updated build');
    expect(second).not.toBe(first);
    await page.goto(server.url.href);
    await page.getByText('Updated build', { exact: true }).waitFor();
    const entries = await resources(page);
    expect(entries.some((entry) => entry.name.includes(second) && entry.bytes > 0)).toBe(true);
    expect(entries.some((entry) => entry.name.includes(first))).toBe(false);
  } finally {
    await browser.close();
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

async function activeCall(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (button) => button.getAttribute('aria-label') === 'Mute microphone' && !button.disabled,
    ),
  );
}

async function voiceDownloaded(page: Page) {
  await page.waitForFunction(
    () =>
      performance
        .getEntriesByType('resource')
        .some(
          (entry) =>
            entry.name.endsWith('.onnx') && (entry as PerformanceResourceTiming).responseEnd > 0,
        ) &&
      performance
        .getEntriesByType('resource')
        .some(
          (entry) =>
            entry.name.endsWith('.wasm') && (entry as PerformanceResourceTiming).responseEnd > 0,
        ),
  );
}

async function resources(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/assets/'))
      .map((entry) => {
        const timing = entry as PerformanceResourceTiming;
        return {
          name: new URL(entry.name).pathname,
          start: timing.startTime,
          bytes: timing.transferSize,
          encoded: timing.encodedBodySize,
        };
      }),
  );
}

test('a second opening reuses public build assets and voice downloads follow the page paint', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-cache-'));
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(runtime.url);
    await page.getByRole('button', { name: 'Start conversation', exact: true }).waitFor();
    await voiceDownloaded(page);
    const first = await resources(page);
    const loaded = await page.evaluate(
      () =>
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd,
    );
    expect(first.filter((entry) => /\.(onnx|wasm)$/.test(entry.name)).length).toBe(2);
    for (const entry of first.filter((entry) => /\.(onnx|wasm)$/.test(entry.name)))
      expect(entry.start).toBeGreaterThan(loaded + 900);
    expect(first.reduce((sum, entry) => sum + entry.bytes, 0)).toBeGreaterThan(4_000_000);
    await page.goto(runtime.url);
    await voiceDownloaded(page);
    const second = await resources(page);
    expect(second.length).toBe(first.length);
    expect(second.every((entry) => entry.bytes === 0)).toBe(true);
    console.log(JSON.stringify({ staticCache: { first, second } }));
  } finally {
    await browser.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

for (const stale of [false, true]) {
  test(`an immediate call survives a delayed model download with ${stale ? 'previous' : 'current'} build URLs`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-browser-delayed-voice-'));
    const runtime = startTestRuntime({ home, cwd: home, port: 0 });
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const previous = 'a'.repeat(64);
    const responses: { path: string; cache: string | undefined }[] = [];
    let release!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
      });
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.includes(`/assets/${previous}/`))
          responses.push({ path, cache: response.headers()['cache-control'] });
      });
      await page.route('**/assets/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('.onnx')) await modelGate;
        if (stale && url.pathname.endsWith('/client.js')) {
          // A retained bundle has its previous asset base embedded in the code.
          const response = await route.fetch();
          const body = (await response.text()).replaceAll(
            /\/assets\/[a-f0-9]{64}/g,
            `/assets/${previous}`,
          );
          await route.fulfill({ response, body });
        } else await route.continue();
      });
      const requested = page.waitForRequest(/\.onnx$/);
      await page.goto(runtime.url);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await requested;
      await page.getByRole('button', { name: 'End call', exact: true }).waitFor();
      release();
      await activeCall(page);
      if (stale) {
        for (const suffix of ['.onnx', '.wasm', '.mjs', '/earcons/ready.wav'])
          expect(responses.map((response) => response.path).join('\n')).toContain(suffix);
        expect(responses.every((response) => response.cache === 'no-store')).toBe(true);
      }
      await page.getByRole('button', { name: 'End call', exact: true }).click();
    } finally {
      release();
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);
}

test('focusing the call action warms voice before the deferred download and a call starts', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-voice-intent-'));
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await page.goto(runtime.url);
    const call = page.getByRole('button', { name: 'Start conversation', exact: true });
    await call.focus();
    await voiceDownloaded(page);
    const entries = await resources(page);
    const loaded = await page.evaluate(
      () =>
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd,
    );
    expect(entries.find((entry) => entry.name.endsWith('.onnx'))!.start).toBeLessThan(
      loaded + 1000,
    );
    await call.click();
    await page.getByRole('button', { name: 'End call', exact: true }).waitFor();
    await activeCall(page);
    await page.getByRole('button', { name: 'End call', exact: true }).click();
  } finally {
    await browser.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

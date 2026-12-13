import { expect, test } from 'bun:test';
import type { PlaybackProgress } from '@ovh/core/contracts';
import { chromium, type Browser } from 'playwright';

const burstSamples = 108_000;
const silenceSamples = 28_800;

interface ProbeUrls {
  url: string;
  playback: string;
}

interface Receipt {
  data: { progress: PlaybackProgress };
}

interface BurstMetrics {
  burstSamples: number;
  silenceSamples: number;
  trim: boolean;
  receipts: Receipt[];
}

function startProbe(trim: boolean) {
  return Bun.spawn(
    [
      process.execPath,
      'tests/browser/voice-server.ts',
      '--burst',
      ...(trim ? [] : ['--keep-silence']),
    ],
    {
      stdout: 'pipe',
      stderr: 'inherit',
      env: { ...process.env, OPENAI_API_KEY: 'synthetic-browser-probe' },
    },
  );
}

async function probeUrls(stdout: ReadableStream<Uint8Array>): Promise<ProbeUrls> {
  const reader = stdout.getReader();
  const timeout = setTimeout(() => void reader.cancel(), 5_000);
  const decoder = new TextDecoder();
  let output = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('Browser probe stopped or timed out before publishing its URLs');
      output += decoder.decode(value, { stream: true });
      const newline = output.indexOf('\n');
      if (newline >= 0) return JSON.parse(output.slice(0, newline)) as ProbeUrls;
    }
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}

async function waitForPlayback(url: string): Promise<BurstMetrics> {
  const deadline = performance.now() + 13_000;
  let latest: PlaybackProgress | undefined;
  while (performance.now() < deadline) {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) throw new Error(`Browser probe metrics returned HTTP ${response.status}`);
    const metrics = (await response.json()) as BurstMetrics;
    latest = metrics.receipts.at(-1)?.data.progress;
    if (latest?.samplePosition === burstSamples) return metrics;
    await Bun.sleep(200);
  }
  throw new Error(
    `Browser did not reach sample ${burstSamples}. Last receipt: ${JSON.stringify(latest)}`,
  );
}

async function verifyBurst(browser: Browser, urls: ProbeUrls, trim: boolean): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.goto(urls.url, { timeout: 5_000 });
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = () => {
        const context = new AudioContext();
        const source = context.createConstantSource();
        const destination = context.createMediaStreamDestination();
        source.offset.value = 0;
        source.connect(destination);
        source.start();
        return Promise.resolve(destination.stream);
      };
    });
    await page
      .getByRole('button', { name: 'Start conversation', exact: true })
      .click({ timeout: 5_000 });
    await page
      .getByRole('button', { name: 'End conversation', exact: true })
      .waitFor({ timeout: 5_000 });
    const metrics = await waitForPlayback(urls.playback);
    expect(metrics).toMatchObject({ burstSamples, silenceSamples, trim });
    const completeIndex = metrics.receipts.findIndex(
      ({ data }) => data.progress.samplePosition === burstSamples,
    );
    expect(completeIndex, `No completion receipt with trim=${trim}`).toBeGreaterThanOrEqual(0);
    const beforeCompletion = metrics.receipts.slice(0, completeIndex);
    const started = beforeCompletion.some(
      ({ data: { progress } }) =>
        progress.rendered > 0 && (progress.samplePosition ?? burstSamples) < burstSamples,
    );
    expect(started, `No in-progress playback receipt with trim=${trim}`).toBe(true);
    const buffered = beforeCompletion.some(
      ({ data: { progress } }) =>
        progress.received === burstSamples && progress.rendered < burstSamples,
    );
    expect(buffered, `Burst was not fully received before completion with trim=${trim}`).toBe(true);
    expect(metrics.receipts[completeIndex]!.data.progress).toMatchObject({
      samplePosition: burstSamples,
      positionConfidence: 'exact',
      received: burstSamples,
      rendered: burstSamples,
      discarded: 0,
      quietTrimmed: 0,
      missing: 0,
    });
  } finally {
    await page.close();
  }
}

test('plays every sample of an early provider burst with silence trimming enabled or disabled', async () => {
  const browser = await chromium.launch({ timeout: 5_000 });
  const children: ReturnType<typeof startProbe>[] = [];
  try {
    const probes = [true, false].map((trim) => {
      const child = startProbe(trim);
      children.push(child);
      return { trim, child };
    });
    await Promise.all(
      probes.map(async ({ trim, child }) =>
        verifyBurst(browser, await probeUrls(child.stdout), trim),
      ),
    );
  } finally {
    for (const child of children) child.kill('SIGTERM');
    await Promise.all([browser.close(), ...children.map((child) => child.exited)]);
  }
}, 30_000);

test('the hearing-test worklet captures a live browser audio track', async () => {
  const built = await Bun.build({
    entrypoints: ['apps/web/platform/hearing-capture.ts'],
    target: 'browser',
  });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      switch (new URL(request.url).pathname) {
        case '/worklet.js':
          return new Response(Bun.file('dist/web/worklet.js'));
        case '/tap.js':
          return new Response(built.outputs[0]);
        default:
          return new Response('<!DOCTYPE html>', { headers: { 'Content-Type': 'text/html' } });
      }
    },
  });
  const browser = await chromium.launch({ timeout: 5000 });
  try {
    const page = await browser.newPage();
    await page.goto(server.url.href);
    const sample = await page.evaluate(async () => {
      const context = new AudioContext({ sampleRate: 24000 });
      const track = context.createMediaStreamDestination();
      const constant = context.createConstantSource();
      constant.offset.value = 0.25;
      constant.connect(track);
      const source = context.createMediaStreamSource(track.stream);
      await context.audioWorklet.addModule('/worklet.js');
      const moduleUrl = new URL('/tap.js', location.href).href;
      const { rtcHearingTap } = (await import(
        moduleUrl
      )) as typeof import('../../apps/web/platform/hearing-capture');
      let dispose: (() => void) | undefined;
      try {
        return await new Promise<number>((resolve) => {
          dispose = rtcHearingTap(context, source, ({ pcm }) => {
            const value = new DataView(pcm.buffer).getInt16(0, true);
            if (value) resolve(value);
          });
          constant.start();
          void context.resume();
        });
      } finally {
        dispose?.();
        track.stream.getTracks().forEach((item) => item.stop());
        await context.close();
      }
    });
    expect(sample).toBe(8192);
  } finally {
    await browser.close();
    await server.stop(true);
  }
}, 10000);

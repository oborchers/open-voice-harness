import { expect, test } from 'bun:test';
import type { PlaybackProgress } from '@ovh/core/contracts';
import { chromium, type Browser } from 'playwright';

const burstSamples = 192_000;
const silenceSamples = 28_800;
const trimmedSamples = 28_560;

interface ProbeUrls {
  url: string;
  playback: string;
}

interface Receipt {
  time: string;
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
    const first = metrics.receipts.find(
      ({ data: { progress } }) =>
        progress.received === burstSamples && progress.rendered > 0 && progress.rendered < 24000,
    );
    const complete = metrics.receipts.find(
      ({ data }) => data.progress.samplePosition === burstSamples,
    );
    if (!first || !complete)
      throw new Error('Expected initial and completed browser playback receipts');
    expect(first.data.progress.received).toBe(burstSamples);
    expect(first.data.progress.rendered).toBeGreaterThan(0);
    expect(first.data.progress.samplePosition).toBeLessThan(burstSamples);
    expect(Date.parse(complete.time)).toBeGreaterThan(Date.parse(first.time));
    const discarded = trim ? trimmedSamples : 0;
    expect(complete.data.progress).toMatchObject({
      samplePosition: burstSamples,
      positionConfidence: 'exact',
      received: burstSamples,
      rendered: burstSamples - discarded,
      discarded,
      quietTrimmed: discarded,
      missing: 0,
    });
  } finally {
    await page.close();
  }
}

test('plays a provider burst through the browser with and without digital silence trimming', async () => {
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

import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ConversationUsage,
  ConversationUsageGroup,
  LiveSocketFactory,
} from '@ovh/core/contracts';
import { chromium } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string; setup?: object };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        if (frame.setup)
          queueMicrotask(() => events.message(JSON.stringify({ setupComplete: {} })));
        return true;
      },
      close: () => events.closed(),
    };
  },
};

/** A microphone without hardware, and a record of every audio context the page creates. */
function simulatedAudio() {
  const contexts: AudioContext[] = [];
  const Original = window.AudioContext;
  window.AudioContext = class extends Original {
    constructor(options?: AudioContextOptions) {
      super(options);
      contexts.push(this);
    }
  };
  Object.assign(window, { testContexts: contexts });
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

const group = (source: ConversationUsageGroup['source'], usd: number): ConversationUsageGroup => ({
  source,
  payer: 'operator',
  executionRoute: 'direct_model_api',
  model: 'test-model',
  measured: ['requests'],
  requests: 1,
  credits: 0,
  seconds: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  reportedUsd: 0,
  estimatedUsd: usd,
  pricedSamples: 1,
  missing: {},
});
const usage: ConversationUsage = {
  time: { durationMs: 90000, complete: true, active: false },
  costs: {
    currency: 'USD',
    coverageSince: '2026-12-15T12:00:00.000Z',
    complete: true,
    knownUsd: 0.84,
    totals: [group('voice', 0.614321), group('text', 0.17), group('tool', 0.004)],
  },
};

const sizes = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

test('the call cost shows the total and three lines at every size and theme', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-cost-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const size of sizes)
      for (const colorScheme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ baseURL: runtime.url, viewport: size, colorScheme });
        await localMediaPeer(page);
        page.setDefaultTimeout(7500);
        await page.route('**/usage', (route) => route.fulfill({ json: usage }));
        await page.addInitScript(simulatedAudio);
        await page.goto('/');
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await page.getByRole('region', { name: 'Current call' }).getByText('Listening').waitFor();
        // No price sits in the call bar.
        expect(await page.getByRole('region', { name: 'Current call' }).textContent()).not.toMatch(
          /USD|\$/,
        );
        const phone = size.width < 700;
        const header = page.locator('main > header');
        if (phone) {
          await header.getByRole('button', { name: /^More/ }).click();
          await page.getByRole('menuitem', { name: /^Usage/ }).click();
        } else await header.getByRole('button', { name: /^Usage/ }).click();
        const panel = page.getByRole(phone ? 'dialog' : 'complementary', { name: 'Call cost' });
        await panel.getByLabel('Total cost').waitFor();
        expect((await panel.getByLabel('Total cost').textContent())?.replace(/\s/g, ' ')).toBe(
          'TotalUSD 0.84',
        );
        const lines = await panel.getByLabel('Cost lines').locator('> *').allTextContents();
        expect(lines.map((line) => line.replace(/\s/g, ' '))).toEqual([
          'VoiceUSD 0.61',
          'TextUSD 0.17',
          'Web search< USD 0.01',
        ]);
        await panel.getByRole('button', { name: /^Voice/ }).click();
        await panel.getByText('USD 0.614321').waitFor();
        const box = (await panel.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `cost-${size.width}x${size.height}-${colorScheme}.png`),
          });
        if (phone) await panel.getByRole('button', { name: 'Back' }).click();
        else await page.keyboard.press('Escape');
        await page
          .getByRole('region', { name: 'Current call' })
          .getByRole('button', { name: 'End call', exact: true })
          .click();
        await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
        // Leaving sends a finish that still waits. Closing an automated page tells it nothing.
        await page.goto('about:blank');
        await page.close();
      }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 60000);

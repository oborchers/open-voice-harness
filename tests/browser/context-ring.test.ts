import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketEvents, LiveSocketFactory } from '@ovh/core/contracts';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { geminiPeer } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';
import { dataPeer } from './data-peer';

const cases = [
  {
    name: 'desktop',
    adapter: 'gpt-live',
    model: 'gpt-live-1.1',
    settings: 'responsesModel = "gpt-6-luna"\nvoice = "nuri"',
    start: { type: 'session.started', session: { id: 'sess-fixture' } },
    usage: { type: 'session.usage.updated', context_window: { usage_ratio: 0.8 } },
    label: '80% used, last measured',
    limit: '128,000 tokens',
    source: 'Last measured (gpt-live)',
    viewport: { width: 1440, height: 900 },
  },
  {
    name: 'mobile',
    adapter: 'gemini-live',
    model: 'gemini-live-1',
    settings: 'voice = "Kore"',
    start: undefined,
    usage: {
      total_input_tokens: 32768,
      total_tokens: 32768,
      input_tokens_by_modality: [{ modality: 'text', tokens: 32768 }],
    },
    label: '25% used, estimated',
    limit: '131,072 tokens',
    source: 'Estimated (gemini-live)',
    viewport: { width: 390, height: 844 },
  },
] as const;

async function mockMicrophone(page: Page) {
  await page.addInitScript(() => {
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
}

function setup(home: string, layout: (typeof cases)[number]) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Synthetic context usage probe"
[profile.live]
adapter = "${layout.adapter}"
[profile.live.adapters.${layout.adapter}]
model = "${layout.model}"
${layout.settings}
[profile.summary]
enabled = false
`,
  );
  let remote: LiveSocketEvents | undefined;
  const gemini = geminiPeer();
  const sockets: LiveSocketFactory = {
    open(events) {
      remote = events;
      queueMicrotask(() => events.open());
      let starting = true;
      return {
        send() {
          if (starting) queueMicrotask(() => events.message(JSON.stringify(layout.start)));
          starting = false;
          return true;
        },
        close() {},
      };
    },
  };
  const runtime = startTestRuntime(
    { home, cwd: home, port: 0 },
    { liveSockets: layout.adapter === 'gpt-live' ? sockets : gemini.factory },
  );
  const report = () =>
    layout.adapter === 'gpt-live'
      ? remote!.message(JSON.stringify(layout.usage))
      : gemini.status('idle', layout.usage);
  return { runtime, report };
}

for (const layout of cases) {
  test(`context ring opens with the keyboard on ${layout.name}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-context-ring-'));
    const { runtime, report } = setup(home, layout);
    const browser = await chromium.launch();
    try {
      const mobile = layout.name === 'mobile';
      const page = await browser.newPage({
        viewport: layout.viewport,
        locale: 'en-US',
        isMobile: mobile,
        hasTouch: mobile,
      });
      await localMediaPeer(page);
      if (layout.adapter === 'gemini-live') await dataPeer(page);
      page.setDefaultTimeout(7500);
      await mockMicrophone(page);
      await page.goto(runtime.url);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      const missing = page.getByRole('button', { name: 'Context window. Context value missing' });
      await missing.locator('span').evaluate((el) => {
        if (getComputedStyle(el).borderTopStyle !== 'dashed')
          throw new Error('The missing value must have a dashed ring');
      });
      report();
      const ring = page.getByRole('button', { name: `Context window. ${layout.label}` });
      await ring.focus();
      await page.keyboard.press('Enter');
      const details = page.getByRole('dialog', { name: 'Context window details' });
      await details.getByText(layout.model, { exact: true }).waitFor();
      await details.getByText(layout.limit, { exact: true }).waitFor();
      await details.getByText(layout.source, { exact: true }).waitFor();
      expect(await details.locator('time').getAttribute('datetime')).toBeTruthy();
      const ringFill = await ring
        .locator('span')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundImage);
      expect(ringFill).toContain('conic-gradient');
      const bounds = (await details.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(layout.viewport.width);
      const output = process.env['OVH_CONTEXT_SCREENSHOTS'];
      if (output) await page.screenshot({ path: join(output, `context-${layout.name}.png`) });
      await page.keyboard.press('Escape');
      await details.waitFor({ state: 'hidden' });
      await ring.and(page.locator(':focus')).waitFor();
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
}

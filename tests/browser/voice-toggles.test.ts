import { test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';

const config = `config_version=1
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "websocket"
responsesModel = "gpt-6-luna"
`;
/** A provider that accepts every session, so the page is ready without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        return true;
      },
      close: () => events.closed(),
    };
  },
};
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const sizes = [
  { width: 390, height: 844, effort: 'High' },
  { width: 1440, height: 900, effort: 'Low' },
];
const choice = { name: 'Model and reasoning' } as const;

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

test('the start page offers both voice switches, keeps their state and shows them in both themes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-voice-toggles-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  const missed = { name: 'Read missed notices' } as const;
  const typed = { name: 'Speak typed replies' } as const;
  try {
    for (const size of sizes) {
      for (const scheme of ['light', 'dark'] as const) {
        const tag = `${size.width}x${size.height}-${scheme}`;
        const page = await browser.newPage({
          baseURL: runtime.url,
          viewport: size,
          colorScheme: scheme,
        });
        page.setDefaultTimeout(7500);
        await page.addInitScript(simulatedMicrophone);
        await page.goto('/');
        await page.getByRole('button', choice).click();
        const first = page.getByRole('switch', missed);
        const second = page.getByRole('switch', typed);
        await first.waitFor();
        const defaults = [await first.isChecked(), await second.isChecked()];
        if (!defaults[0] || defaults[1]) throw new Error(`wrong defaults ${defaults.join(',')}`);
        await shot(page, `voice-toggles-default-${tag}.png`);
        await first.click();
        await page.waitForFunction(() =>
          document.querySelector('[role=switch][aria-label="Read missed notices"]:not([disabled])'),
        );
        await second.click();
        await page.waitForFunction(() =>
          document.querySelector(
            '[role=switch][aria-label="Speak typed replies"][aria-checked="true"]:not([disabled])',
          ),
        );
        await shot(page, `voice-toggles-changed-${tag}.png`);
        await page.keyboard.press('Escape');
        await page.reload();
        await page.getByRole('button', choice).click();
        await page.getByRole('switch', missed).waitFor();
        if (await page.getByRole('switch', missed).isChecked())
          throw new Error('missed notices came back on');
        if (!(await page.getByRole('switch', typed).isChecked()))
          throw new Error('typed replies came back off');
        await shot(page, `voice-toggles-kept-${tag}.png`);
        // Put the defaults back so the next run starts clean.
        await page.getByRole('switch', missed).click();
        await page.getByRole('switch', typed).click();
        await page.getByRole('switch', typed).and(page.locator('[aria-checked=false]')).waitFor();
        await page.close();
      }
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);

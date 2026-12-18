import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';

const config = `config_version=1
[profile]
prompt = "Jump to end fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "websocket"
responsesModel = "gpt-6-luna"
[profile.summary]
adapter = "none"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { name: '390x844', width: 390, height: 844 },
  { name: '390x420-keyboard', width: 390, height: 420 },
  { name: '1440x900', width: 1440, height: 900 },
];

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    return Promise.resolve(context.createMediaStreamDestination().stream);
  };
}

const viewport = (page: Page) => page.locator('.fade-top');
const scrollTop = (page: Page) => viewport(page).evaluate((element) => element.scrollTop);
const jump = (page: Page) => page.getByRole('button', { name: 'Jump to latest', exact: true });

async function shot(page: Page, name: string) {
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, name) });
  }
}

async function check(scheme: 'light' | 'dark', layout: (typeof layouts)[number]) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-jump-'));
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd: home, port: 0 },
    { liveSockets: provider().factory },
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: layout.width, height: 844 },
      colorScheme: scheme,
    });
    page.setDefaultTimeout(7500);
    await page.addInitScript(simulatedMicrophone);
    await page.goto(runtime.url);
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await page.getByText('Listening', { exact: true }).waitFor();
    const sessionId = runtime.store.events(0)[0]!.sessionId;
    const say = (index: number) =>
      runtime.store.transcript(sessionId, {
        role: index % 2 ? 'assistant' : 'user',
        origin: 'voice',
        hearing: index % 2 ? 'played' : 'received',
        ...(index % 2 ? { responseId: `r-${index}` } : {}),
        text: `Entry ${index}. ${'A line that fills the transcript. '.repeat(3)}`,
      });
    for (let index = 0; index < 30; index++) say(index);
    await page.getByText('Entry 29.').waitFor();
    await page.setViewportSize({ width: layout.width, height: layout.height });

    // At the end, the button is gone.
    expect(await jump(page).count()).toBe(0);

    // Reading above shows it, and a new entry does not move the reader.
    await viewport(page).evaluate((element) => {
      element.scrollTop = 0;
    });
    await jump(page).waitFor();
    const reading = await scrollTop(page);
    say(30);
    await page.getByText('Entry 30.').waitFor({ state: 'attached' });
    await page.waitForFunction(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(reading);
    await shot(page, `jump-${layout.name}-${scheme}.png`);

    // It covers neither the field nor the call bar.
    const button = (await jump(page).boundingBox())!;
    const field = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(field.y);
    expect(button.width).toBeGreaterThanOrEqual(44);
    const dock = await page
      .getByRole('button', { name: /hang up|end call/i })
      .first()
      .boundingBox();
    if (dock) expect(button.y + button.height).toBeLessThanOrEqual(dock.y);

    // One tap reaches the newest entry and the button leaves.
    await jump(page).click();
    await jump(page).waitFor({ state: 'detached' });
    await page.waitForFunction(() => {
      const area = document.querySelector('.fade-top')!;
      return area.scrollHeight - area.scrollTop - area.clientHeight <= 1;
    });
    const last = (await page.getByText('Entry 30.').boundingBox())!;
    const area = (await viewport(page).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(area.y + area.height + 1);
  } finally {
    await browser.close();
    runtime.close();
  }
}

for (const scheme of ['light', 'dark'] as const)
  for (const layout of layouts)
    test(
      `the jump button shows only above the end and covers no input (${layout.name}, ${scheme})`,
      () => check(scheme, layout),
      60_000,
    );

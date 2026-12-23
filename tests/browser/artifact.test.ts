import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';

const layouts = [
  { device: 'phone', width: 390, height: 844 },
  { device: 'desktop', width: 1440, height: 900 },
] as const;
type Layout = (typeof layouts)[number];

const last = 'Write to us by Friday.';
const text = [
  '**The park gets shade.**',
  ...Array.from({ length: 30 }, (_, row) => `Row ${row + 1}: two people dig, one waters.`),
  last,
].join('\n\n');

function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Shown text fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "websocket"
responsesModel = "gpt-6-luna"
[profile.summary]
adapter = "none"
`,
  );
  const gpt = provider();
  const runtime = startTestRuntime({ home, cwd: home, port: 0 }, { liveSockets: gpt.factory });
  const show = async (id: string) => {
    const output = gpt.result(id);
    const none = { id: null, result_id: null, offset: null };
    gpt.call(id, 'artifact', { action: 'open', ...none, title: 'Park trees', text });
    await output;
  };
  return { runtime, gpt, show };
}

async function visit(browser: Browser, url: string, { width, height }: Layout) {
  const phone = width < 600;
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  });
  await page.goto(url);
  return page;
}

/** Whether a tap in the middle of the control reaches it. */
async function reachable(control: Locator) {
  const box = await control.boundingBox();
  if (!box) return false;
  return control.evaluate(
    (node, [x, y]) => {
      const hit = document.elementFromPoint(x!, y!);
      return !!hit && node.contains(hit) && !node.closest('[inert]');
    },
    [box.x + box.width / 2, box.y + box.height / 2],
  );
}

const panelOf = (page: Page) => page.getByRole('region', { name: 'Park trees' });
const gone = (panel: Locator) => panel.waitFor({ state: 'detached' });

async function readsBesideTheCall(page: Page, phone: boolean) {
  const panel = panelOf(page);
  const scrolled = await panel.locator('div[tabindex="0"]').evaluate((area) => {
    area.scrollTop = area.scrollHeight;
    return area.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  expect(await panel.getByText(last).isVisible()).toBe(true);
  for (const name of ['Mute microphone', 'End call'])
    expect(await reachable(page.getByRole('button', { name }))).toBe(true);
  expect(await reachable(page.locator('textarea'))).toBe(true);
  const log = page.getByRole('log', { name: 'Transcript', includeHidden: true });
  expect(await log.evaluate((node) => !!node.closest('[inert]'))).toBe(phone);
}

async function closes(page: Page, phone: boolean) {
  const panel = panelOf(page);
  if (phone) {
    const address = page.url();
    await page.getByRole('button', { name: 'Full screen call' }).click();
    await page.getByRole('button', { name: 'Back to conversation' }).waitFor();
    await page.goBack();
    await panel.waitFor();
    await page.goBack();
    await gone(panel);
    expect(page.url()).toBe(address);
    return;
  }
  await page.getByRole('button', { name: /^Tasks/ }).click();
  await gone(panel);
  await page.getByRole('button', { name: 'Close tasks' }).click();
  await panel.getByRole('button', { name: 'Close text' }).click();
  await gone(panel);
}

for (const layout of layouts) {
  test(`a shown text is readable, closes and comes back on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
    const { runtime, gpt, show } = fixture(home);
    const browser = await chromium.launch();
    try {
      const phone = layout.device === 'phone';
      const page = await visit(browser, runtime.url, layout);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      await show('show');
      const panel = panelOf(page);
      await panel.waitFor();
      await readsBesideTheCall(page, phone);
      await closes(page, phone);

      // Closed stays closed after a reload. The card opens it, and every device agrees.
      const card = page.getByRole('button', { name: /Park trees.*Open text/ });
      await page.reload();
      await card.waitFor();
      expect(await panel.count()).toBe(0);
      await card.click();
      await panel.waitFor();
      await page.reload();
      await panel.waitFor();
      const second = await visit(browser, page.url(), layouts[phone ? 1 : 0]);
      await panelOf(second).getByRole('button', { name: 'Close text' }).click();
      await gone(panel);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

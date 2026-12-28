import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
import { chromium } from './engines';
import { reportPdf } from '../fixtures/documents';
import { headKey, liveKey } from './artifact-fixture';
import { fileFixture, reachable } from './file-fixture';
import { localMediaPeer } from './rtc-peer';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { device: 'phone', width: 390, height: 844 },
  { device: 'desktop', width: 1440, height: 900 },
] as const;
type Layout = (typeof layouts)[number];

const html = new TextEncoder().encode(
  '<h1>Watering plan</h1><p>The beds by the gate get water on <b>Monday</b> and <b>Friday</b>.</p>' +
    '<ul><li>Beans: 8 litres</li><li>Lettuce: 5 litres</li></ul>',
);

async function visit(browser: Browser, url: string, { width, height }: Layout) {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(width < 600 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  });
  await localMediaPeer(page);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  });
  await page.goto(url);
  return page;
}

async function openList(page: Page, phone: boolean) {
  if (!phone) return page.getByRole('button', { name: /^Texts and files/ }).click();
  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name: /^Texts and files/ }).tap();
}

/** The canvases of the shown PDF and the pixels of each. */
const canvases = (panel: Locator) =>
  panel
    .locator('canvas')
    .evaluateAll((all) =>
      (all as HTMLCanvasElement[]).map((canvas) => canvas.width * canvas.height),
    );

/** Waits until the page has drawn the numbered page of the PDF. */
const drawn = (panel: Locator, number: number) =>
  panel.locator(`[data-page="${number}"] canvas`).waitFor();

async function readsThePdf(page: Page, panel: Locator, shot: (name: string) => Promise<void>) {
  const area = panel.getByRole('document');
  await drawn(panel, 1);
  await shot('pdf');
  expect(await panel.locator('[data-page]').count()).toBe(30);
  // The pill leaves while the reader reads on, returns on the way back and stays at the end.
  const pill = panel.getByRole('navigation', { name: 'Items' });
  const scrollTo = async (top: number, opacity: string) => {
    await area.evaluate((node, to) => (node.scrollTop = to), top);
    while ((await pill.evaluate((node) => getComputedStyle(node).opacity)) !== opacity)
      await Bun.sleep(20);
  };
  await scrollTo(600, '0');
  await scrollTo(400, '1');
  await scrollTo(100_000, '1');
  await drawn(panel, 30);
  const last = (await panel.locator('[data-page="30"]').boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual((await pill.boundingBox())!.y);
  // Pages that left the view gave their canvas back.
  await panel.locator('[data-page="1"] canvas').waitFor({ state: 'detached' });
  expect((await canvases(panel)).length).toBeLessThanOrEqual(4);
  const fitted = await area.evaluate((node) => node.scrollWidth);
  await panel.getByRole('button', { name: 'Zoom in' }).click();
  await panel.getByRole('button', { name: 'Fit width' }).waitFor();
  await drawn(panel, 30);
  expect(await area.evaluate((node) => node.scrollWidth)).toBeGreaterThan(fitted * 1.8);
  for (const pixels of await canvases(panel)) expect(pixels).toBeLessThanOrEqual(4_000_000);
  await panel.getByRole('button', { name: 'Fit width' }).click();
  for (const name of ['Mute microphone', 'End call'])
    expect(await reachable(liveKey(page, name))).toBe(true);
}

for (const layout of layouts) {
  test(`a PDF and an HTML file are read and deleted beside a call on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-file-sheet-'));
    const { runtime, gpt, send } = fileFixture(home);
    const browser = await chromium.launch();
    const phone = layout.device === 'phone';
    try {
      const page = await visit(browser, runtime.url, layout);
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(error.message));
      const shot = async (name: string) => {
        if (screenshots)
          await page.screenshot({ path: join(screenshots, `${name}-${layout.width}.png`) });
      };
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      await send('Garden report', 'garden-report.pdf', 'application/pdf', reportPdf(30));
      await send('Watering plan', 'watering-plan.html', 'text/html', html);

      await openList(page, phone);
      const files = page.getByRole('list', { name: 'Conversation files' });
      await files.getByRole('button', { name: /^garden-report\.pdf/ }).waitFor();
      expect(await page.getByRole('list', { name: 'Conversation texts' }).count()).toBe(0);
      await shot('list');
      const row = files.getByRole('button', { name: /^garden-report\.pdf/ });
      // A tap, so that the focus that returns to the menu opens no tooltip over the sheet.
      await (phone ? row.tap() : row.click());

      const panel = page.getByRole('region', { name: 'Garden report' });
      await panel.waitFor();
      for (const name of ['Undo last change', 'Copy text'])
        expect(await panel.getByRole('button', { name }).count()).toBe(0);
      await panel.getByText('Item 2 of 2').waitFor();
      expect(
        await panel.getByRole('link', { name: 'Download file' }).getAttribute('download'),
      ).toBe('garden-report.pdf');
      await panel.getByText('From garden-agent').waitFor();
      await readsThePdf(page, panel, shot);
      await panel.getByRole('button', { name: 'Close file' }).click();
      await panel.waitFor({ state: 'detached' });
      // The call went on all along.
      expect(await page.getByRole('button', { name: 'End call' }).isVisible()).toBe(true);
      expect(gpt.requests.some(({ type }) => type === 'session.close')).toBe(false);

      await page.getByRole('button', { name: /Watering plan.*Open file/ }).click();
      const plan = page.getByRole('region', { name: 'Watering plan' });
      await plan.frameLocator('iframe').getByText('Beans: 8 litres').waitFor();
      // Download is in the head alone.
      expect(await plan.getByRole('link').count()).toBe(1);
      await shot('html');
      await (await headKey(page, plan, 'Delete file')).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
      await plan.waitFor({ state: 'detached' });
      await page.getByText(/^File deleted/).waitFor();
      expect(await page.getByRole('button', { name: /Watering plan/ }).count()).toBe(0);
      expect(failures).toEqual([]);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

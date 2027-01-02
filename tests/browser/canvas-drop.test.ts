/** A file dropped or pasted on the overview becomes a thing, which goes to a recipient by hand. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { askQuestions } from './canvas-fixture';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

async function withCanvas(run: (url: string) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-drop-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ home, cwd, port: 0 });
  const put = (path: string, body: object) =>
    fetch(new URL(path, runtime.url), {
      method: 'PUT',
      headers: { origin: new URL(runtime.url).origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    expect((await put('/v1/settings/canvas', { enabled: true })).status).toBe(200);
    await askQuestions(runtime.url);
    // Without an origin the request is a sender's, which lists whom it reaches.
    const listed = await fetch(new URL('/v1/recipients', runtime.url), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        recipients: [
          { name: 'website-main', area: 'Business', label: 'Website' },
          { name: 'home-main', area: 'Private' },
        ],
      }),
    });
    expect(listed.status).toBe(200);
    await run(runtime.url);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

/** Gives the page files as the system does on a drop or a paste. */
async function give(page: Page, how: 'drop' | 'paste', name: string) {
  await page.evaluate(
    ({ how, name }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 420;
      const pen = canvas.getContext('2d')!;
      pen.fillStyle = '#9db8c9';
      pen.fillRect(0, 0, 640, 420);
      pen.fillStyle = '#4f7a63';
      pen.fillRect(0, 290, 640, 130);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]!), (c) =>
        c.charCodeAt(0),
      );
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: 'image/png' }));
      const target = document.querySelector('[data-stage]')!;
      if (how === 'drop')
        for (const type of ['dragenter', 'dragover', 'drop'])
          target.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
          );
      else
        document.body.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
        );
    },
    { how, name },
  );
}

const windows = (page: Page) => page.getByRole('region', { name: 'Fields' }).locator('[data-tile]');
const shot = (page: Page, name: string) =>
  screenshots ? page.screenshot({ path: join(screenshots, `${name}.png`) }) : undefined;

for (const [name, engine] of Object.entries({ chromium, webkit }))
  test(`${name}: a dropped and a pasted file become things, and one goes to a recipient`, async () => {
    await withCanvas(async (url) => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({
          baseURL: url,
          viewport: { width: 1440, height: 900 },
        });
        page.setDefaultTimeout(7500);
        await page.goto('/');
        await page.waitForURL('**/canvas');
        const overview = page.getByRole('group', { name: 'View' }).getByRole('button', {
          name: 'Overview',
          exact: true,
        });
        await overview.click();
        await windows(page).first().waitFor();
        await give(page, 'drop', 'Screenshot.png');
        const dropped = page.getByRole('button', { name: /^No\. \d+, Screenshot\.png/ });
        await dropped.waitFor();
        await give(page, 'paste', 'image.png');
        await page.getByRole('button', { name: /Pasted image/ }).waitFor();
        await shot(page, `${name}-dropped`);

        await dropped.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Send to' }).click();
        await shot(page, `${name}-send-to`);
        await page.getByRole('menuitem', { name: 'Website', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('textbox').fill('The heading is too small');
        await shot(page, `${name}-instruction`);
        await dialog.getByRole('button', { name: 'Send', exact: true }).click();
        await page.getByRole('button', { name: /Screenshot\.png, Sent to Website/ }).waitFor();
        await shot(page, `${name}-sent`);

        // The workbench takes a file too, where it is let go, and sends from its window.
        await page.getByRole('button', { name: /^Workbench/ }).click();
        await page.getByText('or drop files here').waitFor();
        await shot(page, `${name}-bench-empty`);
        await give(page, 'drop', 'Invoice.png');
        const laid = page.getByRole('article', { name: 'Invoice.png' });
        await laid.getByRole('img', { name: 'Invoice.png' }).waitFor();
        await laid.getByRole('heading', { name: 'Invoice.png' }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Send to' }).click();
        await page.getByRole('menuitem', { name: 'home-main', exact: true }).waitFor();
        await shot(page, `${name}-bench`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await overview.click();

        // The card of the file says the same and takes the order back.
        await page.getByRole('button', { name: /Screenshot\.png, Sent to/ }).click();
        const card = page.getByRole('region', { name: 'File' });
        await card.getByRole('status').getByText('Sent to Website').waitFor();
        await card.getByRole('img', { name: 'Screenshot.png' }).waitFor();
        await page.waitForFunction(() =>
          document.getAnimations().every((run) => run.playState !== 'running'),
        );
        await shot(page, `${name}-card`);
        await card.getByRole('button', { name: 'Take back from Website' }).click();
        await card.getByRole('status').waitFor({ state: 'detached' });
        expect(await card.getByRole('button', { name: /Take back/ }).count()).toBe(0);
      } finally {
        await browser.close();
      }
    });
  }, 60_000);

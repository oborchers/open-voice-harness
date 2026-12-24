import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import type { FileUploadTicket, JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { reportPdf } from '../fixtures/documents';
import { provider } from '../integration/live-tool-helper';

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

function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "File sheet fixture"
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
  const token = createToken({ home, cwd: home }, 'garden-agent');
  const tool = async (name: string, args: JsonValue) => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const response = await fetch(new URL('mcp', runtime.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(call),
    });
    const body = (await response.json()) as { result: { structuredContent: unknown } };
    return body.result.structuredContent;
  };
  /** Another agent puts a file into the conversation and shows it as an artifact. */
  const send = async (title: string, name: string, type: string, bytes: Uint8Array) => {
    const session = runtime.messages.ports.sessionId;
    const conversation = runtime.store.session(session).conversationId;
    const made = (await tool('file_upload', {
      conversation_id: conversation,
      name,
      media_type: type,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })) as Required<FileUploadTicket>;
    await fetch(made.upload_url, { method: 'POST', body: Buffer.from(bytes) });
    await tool('artifact_create', {
      conversation_id: conversation,
      title,
      file_id: made.file_id,
    });
  };
  return { runtime, gpt, send };
}

async function visit(browser: Browser, url: string, { width, height }: Layout) {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(width < 600 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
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
  await area.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await drawn(panel, 30);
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
    expect(await reachable(page.getByRole('button', { name }))).toBe(true);
}

for (const layout of layouts) {
  test(`a PDF and an HTML file are read and deleted beside a call on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-file-sheet-'));
    const { runtime, gpt, send } = fixture(home);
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
      // The sender's name stays whole beside the five keys.
      expect(
        await panel
          .getByText('From garden-agent')
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await readsThePdf(page, panel, shot);
      await panel.getByRole('button', { name: 'Close file' }).click();
      await panel.waitFor({ state: 'detached' });
      // The call went on all along.
      expect(await page.getByRole('button', { name: 'End call' }).isVisible()).toBe(true);
      expect(gpt.requests.some(({ type }) => type === 'session.close')).toBe(false);

      await page.getByRole('button', { name: /Watering plan.*Open file/ }).click();
      const plan = page.getByRole('region', { name: 'Watering plan' });
      await plan.getByText('Beans: 8 litres').waitFor();
      // Download is in the head alone.
      expect(await plan.getByRole('link').count()).toBe(1);
      await shot('html');
      await plan.getByRole('button', { name: 'Delete file' }).click();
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

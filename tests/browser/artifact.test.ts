import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import type { JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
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
  const none = { id: null, title: null, text: null, edits: null, revision: null };
  const use = async (id: string, fields: Record<string, JsonValue>) => {
    const output = gpt.result(id);
    gpt.call(id, 'artifact', { ...none, result_id: null, offset: null, ...fields });
    await output;
  };
  const show = (id: string) => use(id, { action: 'open', title: 'Park trees', text });
  const token = createToken({ home, cwd: home }, 'content-agent');
  /** What another agent does with its own credential. */
  const send = (path: string, method: string, body: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  return { runtime, gpt, show, use, send };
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
  // On a phone the empty field makes room for the text.
  if (phone) expect(await page.locator('textarea').count()).toBe(0);
  else expect(await reachable(page.locator('textarea'))).toBe(true);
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

      // An unsent message keeps its field while a text is read.
      const field = page.locator('textarea');
      await field.fill('Ask about the oak');
      await page.getByRole('button', { name: /Park trees.*Open text/ }).click();
      await panel.waitFor();
      expect(await reachable(field)).toBe(true);
      await field.fill('');
      if (phone) await gone(field);
      await panel.getByRole('button', { name: 'Close text' }).click();
      await gone(panel);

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

for (const layout of layouts) {
  test(`an agent's new text leaves the open one in place on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
    const { runtime, gpt, show, send } = fixture(home);
    const browser = await chromium.launch();
    const shot = async (page: Page, name: string) => {
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `${name}-${layout.width}.png`) });
    };
    try {
      const page = await visit(browser, runtime.url, layout);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      await show('show');
      const panel = panelOf(page);
      await panel.waitFor();

      const session = runtime.messages.ports.sessionId;
      const made = await send('v1/artifacts', 'POST', {
        conversation_id: runtime.store.session(session).conversationId,
        title: 'Invitation',
        text: 'Come on Saturday.',
      });
      expect(made.status).toBe(200);
      const { id } = (await made.json()) as { id: string };
      const card = page.getByRole('button', { name: /Invitation.*content-agent.*Open text/ });
      await card.waitFor({ state: 'attached' });
      expect(await panel.getByText('Row 1:').isVisible()).toBe(true);
      expect(await page.getByRole('region', { name: 'Invitation' }).count()).toBe(0);
      await shot(page, 'second-arrived');

      await panel.getByRole('button', { name: 'Close text' }).click();
      await gone(panel);
      await shot(page, 'card');
      await card.click();
      const added = page.getByRole('region', { name: 'Invitation' });
      await added.getByText('From content-agent').waitFor();
      await shot(page, 'from-agent');

      const patch = { revision: 1, edits: [{ old: 'Saturday', new: 'Sunday' }] };
      expect((await send(`v1/artifacts/${id}`, 'PATCH', patch)).status).toBe(200);
      await added.getByText('Changed by content-agent').waitFor();
      expect(await added.locator('[data-changed]').textContent()).toContain('Sunday');
      await shot(page, 'changed-by-agent');
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

/** Whether the marked block lies inside the scrolling text. */
const inView = (panel: Locator) =>
  panel.locator('[data-changed]').evaluate((node) => {
    const area = node.closest('div[tabindex="0"]')!.getBoundingClientRect();
    const block = node.getBoundingClientRect();
    return block.top >= area.top && block.bottom <= area.bottom;
  });

for (const layout of layouts) {
  test(`a change is marked in view and Undo restores the text on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
    const { runtime, gpt, show, use } = fixture(home);
    const browser = await chromium.launch();
    const shot = async (page: Page, name: string) => {
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `${name}-${layout.width}.png`) });
    };
    try {
      const page = await visit(browser, runtime.url, layout);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      await show('show');
      const panel = panelOf(page);
      await panel.waitFor();
      const undo = panel.getByRole('button', { name: 'Undo last change' });
      expect(await undo.isDisabled()).toBe(true);
      expect(await reachable(undo)).toBe(true);

      const id = runtime.store.artifacts.current(runtime.messages.ports.sessionId)!.id;
      const edits = [{ old: 'Row 25: two people', new: 'Row 25: three people' }];
      await use('edit', { action: 'edit', id, revision: 1, edits });
      await panel.locator('[data-changed]').waitFor();
      expect(await panel.locator('[data-changed]').textContent()).toContain('three people');
      expect(await inView(panel)).toBe(true);
      await shot(page, 'changed');

      await undo.click();
      await panel.getByText('Row 25: two people').waitFor();
      expect(await panel.locator('[data-changed]').textContent()).toContain('two people');
      expect(await undo.isDisabled()).toBe(true);
      await shot(page, 'undone');

      // A reload reads the same revision again and marks nothing.
      await page.reload();
      await panel.waitFor();
      expect(await panel.locator('[data-changed]').count()).toBe(0);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

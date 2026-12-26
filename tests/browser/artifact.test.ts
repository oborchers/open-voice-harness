import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import type { JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';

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

async function visit(
  browser: Browser,
  url: string,
  { width, height }: Layout,
  colorScheme: 'light' | 'dark' = 'light',
) {
  const phone = width < 600;
  const page = await browser.newPage({
    colorScheme,
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await localMediaPeer(page);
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

      // The closed text gives its history entry back a moment later, which would abort a reload.
      await page.waitForFunction(() => !(history.state as { layer?: number } | null)?.layer);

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

const shoppingTitle = 'Shopping list for planting';

/** Opens "Texts and files" the way the layout offers it. */
async function openArea(page: Page, phone: boolean, count: number) {
  const name = 'Texts and files';
  if (phone) {
    await page.getByRole('button', { name: /^More/ }).click();
    const item = page.getByRole('menuitem', { name: new RegExp(`^${name}`) });
    await item.getByText(`${count} in this conversation`).waitFor();
    await item.click();
  } else {
    await page.getByRole('button', { name: `${name}, ${count} in this conversation` }).click();
  }
  const area = page.getByRole(phone ? 'dialog' : 'complementary', { name });
  await area.waitFor();
  return area;
}

async function entryIsInactive(page: Page, phone: boolean) {
  if (phone) {
    await page.getByRole('button', { name: /^More/ }).click();
    const item = page.getByRole('menuitem', { name: /^Texts and files.*None yet/ });
    expect(await item.getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Escape');
    return;
  }
  const button = page.getByRole('button', { name: 'Texts and files, None yet' });
  expect(await button.isDisabled()).toBe(true);
}

for (const layout of layouts) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`every text and file is listed and texts page on ${layout.device}, ${scheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
      const { runtime, gpt, show, send } = fixture(home);
      const browser = await chromium.launch();
      const phone = layout.device === 'phone';
      const shot = async (page: Page, name: string) => {
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `${name}-${layout.width}x${layout.height}-${scheme}.png`),
          });
      };
      try {
        const page = await visit(browser, runtime.url, layout, scheme);
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
        while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
        await entryIsInactive(page, phone);

        const session = runtime.messages.ports.sessionId;
        const create = async (title: string, wording: string) => {
          const body = {
            conversation_id: runtime.store.session(session).conversationId,
            title,
            text: wording,
          };
          expect((await send('v1/artifacts', 'POST', body)).status).toBe(200);
        };
        runtime.store.transcript(session, {
          role: 'user',
          text: 'Here is the plan.',
          origin: 'typed',
          hearing: 'received',
          attachments: [
            { kind: 'file', name: 'plan.pdf', reference: 'https://example.test/plan.pdf' },
          ],
        });
        await show('show');
        await create('Invitation', 'Come on Saturday.');
        await create(shoppingTitle, 'Two spades and a watering can.');
        await panelOf(page).waitFor();
        await panelOf(page).getByRole('button', { name: 'Close text' }).click();
        await gone(panelOf(page));

        const area = await openArea(page, phone, 4);
        const rows = area.getByRole('list', { name: 'Conversation texts' }).getByRole('button');
        await rows.nth(2).waitFor();
        const titles = [shoppingTitle, 'Invitation', 'Park trees'];
        const listed = await rows.allTextContents();
        expect(listed.map((row) => titles.find((title) => row.startsWith(title)))).toEqual(titles);
        expect(await rows.nth(1).textContent()).toContain('Unread · From content-agent');
        await area.getByRole('list', { name: 'Conversation files' }).waitFor();
        await shot(page, 'list');

        await rows.nth(1).click();
        const invitation = page.getByRole('region', { name: 'Invitation' });
        await invitation.getByText('Come on Saturday.').waitFor();
        await area.waitFor({ state: 'detached' });
        const pager = page.getByRole('navigation', { name: 'Texts' });
        await pager.getByText('2 of 3').waitFor();
        for (const name of ['Mute microphone', 'End call'])
          expect(await reachable(page.getByRole('button', { name }))).toBe(true);
        for (const name of ['Previous text', 'Next text']) {
          const box = await pager.getByRole('button', { name }).boundingBox();
          expect([box!.width, box!.height]).toEqual([44, 44]);
        }
        await shot(page, 'text');

        await pager.getByRole('button', { name: 'Next text' }).click();
        await pager.getByText('3 of 3').waitFor();
        await panelOf(page).getByText('Row 1:').waitFor();
        await pager.getByRole('button', { name: 'Previous text' }).click();
        await pager.getByText('2 of 3').waitFor();
        await pager.getByRole('button', { name: 'Previous text' }).click();
        await pager.getByText('1 of 3').waitFor();
        const shopping = page.getByRole('region', { name: shoppingTitle });
        await shopping.getByText('Two spades').waitFor();
        // A long title takes a second line instead of being cut.
        const heading = shopping.getByRole('heading', { name: shoppingTitle });
        // Half a line of tolerance: fonts differ between systems in what hangs below a line.
        const hidden = await heading.evaluate((node) => node.scrollHeight - node.clientHeight);
        expect(hidden).toBeLessThan(10);
        if (phone) expect((await heading.boundingBox())!.height).toBeGreaterThan(30);
        await shot(page, 'long-title');

        // Stepping is an opening: the server holds it, and what was on screen is read.
        expect(runtime.store.artifacts.current(session)?.data.title).toBe(shoppingTitle);
        const unread = () => runtime.store.inbox.unreadTexts(session, 10, 0).length;
        while (unread()) await Bun.sleep(20);

        if (phone) {
          const address = page.url();
          await page.goBack();
          await gone(shopping);
          expect(page.url()).toBe(address);
        }

        // A text that arrives while the list is open appears in it. On a desktop the list lies
        // over the shown text; without one the new text would take its place.
        const again = await openArea(page, phone, 4);
        await create('Thank you note', 'Thanks for digging.');
        await again.getByRole('button', { name: /Thank you note/ }).waitFor();
        await shot(page, 'list-updated');
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 90_000);
  }
}
/** A bar chart as a PNG, so that the test needs no image file. */
function chart(bars: number[], color: [number, number, number]) {
  const [width, height] = [960, 600];
  const rows = Buffer.alloc((width * 3 + 1) * height, 0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const slot = width / bars.length;
      const bar = bars[Math.floor(x / slot)]!;
      const inside = x % slot > slot / 5 && x % slot < (slot * 4) / 5;
      const filled = inside && height - y < bar * height && y < height - 24;
      rows.set(filled ? color : [242, 240, 232], y * (width * 3 + 1) + 1 + x * 3);
    }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

type Fixture = ReturnType<typeof fixture>;
/** What an agent does: declare the file, send its bytes, keep the ID. */
async function upload({ send }: Fixture, conversation: string, bytes: Buffer) {
  const made = await send('v1/files', 'POST', {
    conversation_id: conversation,
    name: 'chart.png',
    media_type: 'image/png',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  expect(made.status).toBe(200);
  const { file_id, upload_url } = (await made.json()) as { file_id: string; upload_url: string };
  const sent = await fetch(upload_url, { method: 'POST', body: bytes as BodyInit });
  expect(sent.status).toBe(200);
  return file_id;
}

const shown = (image: Locator) =>
  image.evaluate(async (node: HTMLImageElement) => {
    await node.decode();
    const { width, height } = node.getBoundingClientRect();
    return { width, height, source: node.getAttribute('src')! };
  });

async function enlarges(page: Page, panel: Locator) {
  await panel.getByRole('button', { name: 'Open Visitors per month' }).click();
  const dialog = page.getByRole('dialog', { name: 'Visitors per month' });
  await dialog.getByRole('img', { name: 'Visitors per month' }).waitFor();
  return dialog;
}

for (const layout of layouts) {
  test(`a text shows its own images and loads nothing else on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
    const app = fixture(home);
    const { runtime, gpt, send } = app;
    const browser = await chromium.launch();
    const shot = async (page: Page, name: string) => {
      if (!screenshots) return;
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.screenshot({ path: join(screenshots, `${name}-${layout.width}-${theme}.png`) });
      }
    };
    try {
      const page = await visit(browser, runtime.url, layout);
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      const session = runtime.messages.ports.sessionId;
      const conversation = runtime.store.session(session).conversationId;
      const first = await upload(app, conversation, chart([0.3, 0.45, 0.6, 0.8], [38, 122, 87]));
      const made = await send('v1/artifacts', 'POST', {
        conversation_id: conversation,
        title: 'Park post',
        text: [
          '**The park gets shade.**',
          `![Visitors per month](${first})`,
          '![A far picture](https://images.example.invalid/pixel.png)',
          'Write to us by Friday.',
        ].join('\n\n'),
      });
      expect(made.status).toBe(200);
      const { id } = (await made.json()) as { id: string };
      const panel = page.getByRole('region', { name: 'Park post' });
      const image = panel.getByRole('img', { name: 'Visitors per month' });
      const before = await shown(image);
      expect(before.source).toBe(`/v1/conversations/${conversation}/attachments/${first}`);
      expect(before.height).toBeLessThanOrEqual(320);
      expect(before.width).toBeLessThanOrEqual(layout.width);
      // The foreign address stays its description and no request leaves for it.
      expect(await panel.getByText('A far picture').isVisible()).toBe(true);
      expect(await panel.getByRole('img').count()).toBe(1);
      await shot(page, 'post');

      // Escape closes the large image and leaves the text open.
      await enlarges(page, panel);
      await shot(page, 'enlarged');
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      expect(await panel.isVisible()).toBe(true);

      const second = await upload(app, conversation, chart([0.8, 0.5, 0.35, 0.2], [176, 92, 46]));
      const patch = { revision: 1, edits: [{ old: first, new: second }] };
      expect((await send(`v1/artifacts/${id}`, 'PATCH', patch)).status).toBe(200);
      await panel.locator(`[data-changed] img[src$="${second}"]`).waitFor();
      await shown(image);
      await shot(page, 'swapped');

      // A file that is gone gives a quiet note instead of a broken picture.
      rmSync(join(home, 'state/attachments', session, second));
      await page.reload();
      await panel.getByText('This image cannot be displayed.').waitFor();
      await shot(page, 'missing');
      const origin = new URL(runtime.url).host;
      expect(requests.filter((url) => new URL(url).host !== origin)).toEqual([]);
      expect(requests.some((url) => url.endsWith(first))).toBe(true);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

for (const layout of layouts) {
  test(`a text is deleted after a question and leaves one line on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
    const { runtime, send } = fixture(home);
    const browser = await chromium.launch();
    const shot = async (page: Page, name: string) => {
      if (!screenshots) return;
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.screenshot({ path: join(screenshots, `${name}-${layout.width}-${theme}.png`) });
      }
    };
    try {
      const phone = layout.device === 'phone';
      const session = runtime.messages.ports.sessionId;
      for (let turn = 1; turn <= 20; turn++)
        runtime.store.transcript(session, {
          role: turn % 2 ? 'user' : 'assistant',
          origin: 'voice',
          hearing: turn % 2 ? 'received' : 'heard',
          text: `Turn ${turn}: we talk about the trees in the park and when to water them.`,
        });
      const create = (title: string, wording: string) =>
        send('v1/artifacts', 'POST', {
          conversation_id: runtime.store.session(session).conversationId,
          title,
          text: wording,
        });
      expect((await create('Park trees', text)).status).toBe(200);
      expect((await create('Invitation', 'Come on Saturday.')).status).toBe(200);
      const conversation = runtime.store.session(session).conversationId;
      const page = await visit(browser, new URL(`c/${conversation}`, runtime.url).href, layout);
      const panel = panelOf(page);
      await panel.waitFor();
      const remove = panel.getByRole('button', { name: 'Delete text' });
      expect(await reachable(remove)).toBe(true);
      await shot(page, 'head');

      // Away from the end the history offers the way back, but never over a text on a phone.
      const log = page.getByRole('log', { name: 'Transcript', includeHidden: true });
      await log.evaluate((node) => {
        node.parentElement!.scrollTop = 0;
      });
      const jump = page.locator('button[aria-label="Jump to latest"]');
      await jump.waitFor({ state: 'attached' });
      expect(await reachable(jump)).toBe(!phone);
      await shot(page, 'open-text');

      await remove.click();
      const question = page.getByRole('alertdialog', { name: 'Delete text?' });
      await question.getByText('“Park trees” is removed permanently.', { exact: false }).waitFor();
      await shot(page, 'confirm');
      await question.getByRole('button', { name: 'Delete' }).click();
      await gone(panel);

      const line = page.getByText(/^Text deleted · /);
      await line.waitFor();
      expect(await page.getByRole('button', { name: /Park trees/ }).count()).toBe(0);
      await line.scrollIntoViewIfNeeded();
      await shot(page, 'history');
      await page.reload();
      await line.waitFor();
      expect(await line.count()).toBe(1);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

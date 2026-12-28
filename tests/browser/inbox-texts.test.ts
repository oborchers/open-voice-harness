import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { chromium } from './engines';
import type { ConversationSelection, InboxStatus, JsonValue } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { device: 'phone', width: 390, height: 844 },
  { device: 'desktop', width: 1440, height: 900 },
] as const;
type Layout = (typeof layouts)[number];

function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Unread text fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const token = createToken({ home, cwd: home }, 'content-agent');
  const send = async (path: string, method: string, body?: JsonValue, bearer?: string) => {
    const response = await fetch(new URL(path, runtime.url), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as unknown;
  };
  /** What another agent does with its own credential. */
  const agent = (path: string, method: string, body: JsonValue) => send(path, method, body, token);
  const create = async () =>
    ((await send('v1/conversations', 'POST')) as ConversationSelection).conversation.id;
  const unread = async () =>
    ((await send('v1/inbox/status', 'GET')) as InboxStatus).counts.artifact.unread;
  return { runtime, agent, create, unread };
}

async function visit(browser: Browser, url: string, { width, height }: Layout) {
  const phone = width < 600;
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await page.goto(url);
  return page;
}

async function openInbox(page: Page, phone: boolean) {
  if (phone) {
    await page.getByRole('button', { name: /^More/ }).click();
    await page.getByRole('menuitem', { name: /^Inbox/ }).click();
  } else await page.getByRole('button', { name: /^Inbox/ }).click();
  await page.getByRole('tab', { name: /^Texts/ }).click();
}

/** Categories with three-digit counts stay inside the panel, and so do their counts. */
async function fitsLargeCounts(browser: Browser, url: string, layout: Layout, phone: boolean) {
  const page = await visit(browser, 'about:blank', layout);
  const count = { unread: 123, read: 1234 };
  const counts = { notice: count, question: count, result: count, artifact: count };
  await page.route('**/v1/inbox/status', (route) =>
    route.fulfill({ json: { unreadCount: 492, counts } }),
  );
  await page.goto(url);
  await openInbox(page, phone);
  for (const view of [/^New/, /^Read/]) {
    await page.getByRole('tab', { name: view }).click();
    const list = page.getByRole('tablist', { name: 'Inbox categories' });
    await list.getByRole('tab', { name: /^Texts\s*1/ }).waitFor();
    const overflow = await list.evaluate((element) =>
      [element, ...element.children].map((part) => part.scrollWidth - part.clientWidth),
    );
    expect(overflow).toEqual([0, 0, 0, 0, 0]);
  }
  if (screenshots) await page.screenshot({ path: join(screenshots, `counts-${layout.width}.png`) });
  await page.close();
}

async function eventually(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error('Timed out');
}

for (const layout of layouts) {
  test(`a new text waits unread and a tap reads it on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-inbox-texts-'));
    const { runtime, agent, create, unread } = fixture(home);
    const browser = await chromium.launch();
    const phone = layout.device === 'phone';
    const shot = async (page: Page, name: string) => {
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `${name}-${page.viewportSize()!.width}.png`),
        });
    };
    try {
      const away = await create();
      for (let line = 1; line <= 40; line++)
        runtime.store.transcript(parseId('ses', `ses_${away.slice(5)}`), {
          role: 'user',
          text: `Line ${line}`,
          origin: 'typed',
          hearing: 'received',
        });
      const here = await create();
      const page = await visit(browser, new URL(`c/${here}`, runtime.url).href, layout);
      const badge = page.getByRole('button', {
        name: phone ? 'More, 1 unread' : /^Inbox.*1 unread/,
      });
      const made = (await agent('v1/artifacts', 'POST', {
        conversation_id: away,
        title: 'Invitation',
        text: 'Come on **Saturday**.',
      })) as { id: string };
      await badge.waitFor();

      await openInbox(page, phone);
      // The card in the transcript has a similar name: take the entry inside the inbox.
      const inbox = page.getByRole('complementary', { name: 'Inbox' });
      const entry = inbox.getByRole('button', { name: /Invitation.*content-agent/ });
      await entry.waitFor();
      await shot(page, 'unread');
      await entry.click();
      const panel = page.getByRole('region', { name: 'Invitation' });
      await panel.getByText('Saturday').waitFor();
      expect(page.url()).toContain(away);
      await page.getByText('Line 40', { exact: true }).waitFor({ state: 'attached' });
      const fromEnd = () =>
        page.getByRole('log', { includeHidden: true }).evaluate((log) => {
          let area: Element = log;
          while (area.scrollHeight - area.clientHeight < 100) area = area.parentElement!;
          return area.scrollHeight - area.scrollTop - area.clientHeight;
        });
      await eventually(async () => (await fromEnd()) < 40);
      await Bun.sleep(300);
      expect(await fromEnd()).toBeLessThan(40);
      await shot(page, 'opened');
      await eventually(async () => (await unread()) === 0);
      await badge.waitFor({ state: 'detached' });

      // A second device sees it as read and can mark it unread again.
      const second = await visit(browser, runtime.url, layouts[phone ? 1 : 0]);
      await openInbox(second, !phone);
      await second.getByText('No new texts.').waitFor();
      await second.getByRole('tab', { name: /^Read/ }).click();
      await second.getByRole('button', { name: /Invitation.*content-agent/ }).waitFor();
      await shot(second, 'read-second-device');
      await second.getByRole('button', { name: 'Mark as unread' }).click();
      await badge.waitFor();
      expect(await unread()).toBe(1);
      await second.close();
      await fitsLargeCounts(browser, runtime.url, layout, phone);

      // A conversation that is not selected is not reported live: the old version stays in
      // view, so the change waits until the entry is opened again.
      await agent(`v1/artifacts/${made.id}`, 'PATCH', { revision: 1, text: 'Come on Sunday.' });
      await badge.waitFor();
      expect(await unread()).toBe(1);
      // On a phone the open text covers the header, so it closes first.
      if (phone) await panel.getByRole('button', { name: 'Close text' }).click();
      await openInbox(page, phone);
      await page.getByRole('tab', { name: /^New/ }).click();
      await shot(page, 'unread-after-change');
      await entry.click();
      await panel.getByText('Sunday').waitFor();
      await eventually(async () => (await unread()) === 0);

      if (phone) {
        await page.goBack();
        await panel.waitFor({ state: 'detached' });
        expect(page.url()).toContain(away);
      } else await panel.getByRole('button', { name: 'Close text' }).click();
      await panel.waitFor({ state: 'detached' });
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
}

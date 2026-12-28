import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { scrollUp } from '../fixtures/scroll-gesture';

const layouts = [
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '1440x900', width: 1440, height: 900, mobile: false },
];
type Layout = (typeof layouts)[number];
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const words = 'so then we look at the next part of this and see what it does'.split(' ');

interface Speech {
  /** Spoken messages, taking turns. */
  messages: number;
  /** Stored pieces of each message, as transcription delivers them. */
  fragments: number;
}

/** Speech is stored in tiny pieces, so a page of entries is only a few messages. */
function say(
  runtime: ReturnType<typeof startTestRuntime>,
  id: Parameters<typeof conversationId>[0],
  { messages, fragments }: Speech,
) {
  for (let message = 1; message <= messages; message++) {
    const role = message % 2 ? 'user' : 'assistant';
    for (let piece = 0; piece < fragments; piece++)
      runtime.store.transcript(id, {
        role,
        origin: 'voice',
        hearing: role === 'user' ? 'received' : 'played',
        responseId: `turn-${message}`,
        text: piece ? ` ${words[piece % words.length]}` : `Turn ${message}.`,
      });
  }
}

interface Session {
  page: Page;
  /** The reads of older entries so far. */
  older: () => number;
  /** Older reads wait until this is called, and later ones pass. */
  hold: () => () => void;
  fail: (on: boolean) => void;
  /** Opens a second conversation in the same page. */
  other: () => Promise<void>;
}

async function session(layout: Layout, speech: Speech, run: (session: Session) => Promise<void>) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-scroll-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => new FakeLive() });
  const id = runtime.store.conversations.selected(cwd)!;
  say(runtime, id, speech);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.mobile,
      hasTouch: layout.mobile,
    });
    page.setDefaultTimeout(7500);
    let older = 0;
    let failing = false;
    let gate: Promise<void> | undefined;
    await page.route(`**/v1/conversations/${conversationId(id)}?*before=*`, async (route) => {
      older++;
      await gate;
      return failing ? route.abort() : route.continue();
    });
    await page.goto(new URL(`/c/${conversationId(id)}`, runtime.url).href);
    await page.getByRole('log').getByText(`Turn ${speech.messages}.`).waitFor();
    await run({
      page,
      older: () => older,
      hold: () => {
        const release = Promise.withResolvers<void>();
        gate = release.promise;
        return () => {
          gate = undefined;
          release.resolve();
        };
      },
      fail: (on) => {
        failing = on;
      },
      other: async () => {
        const next = runtime.store.create(cwd).id;
        runtime.store.transcript(next, {
          role: 'user',
          origin: 'typed',
          hearing: 'received',
          text: 'Another conversation.',
        });
        await page.evaluate(
          (path) => {
            history.pushState(null, '', path);
            dispatchEvent(new PopStateEvent('popstate'));
          },
          `/c/${conversationId(next)}`,
        );
      },
    });
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

const area = (page: Page) => page.locator('.fade-top');
const size = (page: Page) =>
  area(page).evaluate(({ scrollHeight, clientHeight, scrollTop }) => ({
    scrollHeight,
    clientHeight,
    scrollTop,
  }));
/** Long enough for a read and for whatever it would set off, over three rest periods. */
const quiet = (page: Page) => page.waitForTimeout(500);

/** The first message on screen and where it is. */
const reading = (page: Page) =>
  area(page).evaluate((element) => {
    const edge = element.getBoundingClientRect().top;
    const message = [...element.querySelectorAll('[id^="transcript-"]')].find(
      (node) => node.getBoundingClientRect().bottom > edge + 1,
    )!;
    return { id: message.id, top: message.getBoundingClientRect().top };
  });
const topOf = (page: Page, id: string) =>
  page.locator(`[id="${id}"]`).evaluate((node) => node.getBoundingClientRect().top);

async function shot(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

const long = { messages: 90, fragments: 24 };

test.each(layouts)(
  'a spoken conversation opens with a filled screen without a click or a scroll (%o)',
  (layout) =>
    session(layout, long, async ({ page, older }) => {
      await quiet(page);
      const { scrollHeight, clientHeight } = await size(page);
      expect(scrollHeight).toBeGreaterThan(clientHeight);
      expect(older()).toBeLessThanOrEqual(3);
      await shot(page, `scroll-open-${layout.name}.png`);
    }),
  60000,
);

test.each(layouts)(
  'one scroll up loads one page and keeps the read message in place (%o)',
  (layout) =>
    session(layout, long, async ({ page, older, hold }) => {
      await quiet(page);
      const opened = older();
      for (const round of [1, 2]) {
        const release = hold();
        // A fling that would pass the top many times over.
        await scrollUp(page, layout, 20000);
        await quiet(page);
        expect(older()).toBe(opened + round);
        const before = await reading(page);
        release();
        await quiet(page);
        expect(Math.abs((await topOf(page, before.id)) - before.top)).toBeLessThanOrEqual(1);
        // Nothing more follows until the reader scrolls again.
        await quiet(page);
        expect(older()).toBe(opened + round);
      }
      await shot(page, `scroll-older-${layout.name}.png`);
    }),
  60000,
);

test.each(layouts)(
  'the last page keeps the read message in place and ends the button (%o)',
  (layout) =>
    session(layout, { messages: 50, fragments: 24 }, async ({ page, older, hold }) => {
      await quiet(page);
      await scrollUp(page, layout, 20000);
      await quiet(page);
      expect(older()).toBe(1);
      const release = hold();
      await scrollUp(page, layout, 20000);
      await quiet(page);
      const before = await reading(page);
      release();
      await quiet(page);
      expect(await page.getByRole('button', { name: 'Earlier messages' }).count()).toBe(0);
      expect(Math.abs((await topOf(page, before.id)) - before.top)).toBeLessThanOrEqual(1);
      expect(older()).toBe(2);
    }),
  60000,
);

test.each(layouts)(
  'the button reads the next page, and its focus moves on when it leaves (%o)',
  (layout) =>
    session(layout, { messages: 30, fragments: 24 }, async ({ page }) => {
      await quiet(page);
      const button = page.getByRole('button', { name: 'Earlier messages' });
      await button.focus();
      await page.keyboard.press('Enter');
      await button.waitFor({ state: 'detached' });
      await quiet(page);
      const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
      expect(focused).toContain('Turn 1.');
    }),
  60000,
);

test.each(layouts)(
  'short pages fill a tall screen with a bounded number of reads (%o)',
  (layout) =>
    session(
      { ...layout, height: 6000 },
      { messages: 200, fragments: 2 },
      async ({ page, older }) => {
        await quiet(page);
        await quiet(page);
        expect(older()).toBe(3);
      },
    ),
  60000,
);

test.each(layouts)(
  'a failed read is tried again only on request (%o)',
  (layout) =>
    session(layout, long, async ({ page, older, fail }) => {
      await quiet(page);
      const opened = older();
      fail(true);
      await scrollUp(page, layout, 20000);
      await page.getByText('Couldn’t load earlier messages.').waitFor();
      await scrollUp(page, layout, 20000);
      await quiet(page);
      expect(older()).toBe(opened + 1);
      fail(false);
      await page.getByRole('button', { name: 'Try again' }).click();
      await quiet(page);
      expect(older()).toBe(opened + 2);
      expect(await page.getByText('Couldn’t load earlier messages.').count()).toBe(0);
    }),
  60000,
);

test.each(layouts)(
  'a read that answers after the conversation changed is dropped (%o)',
  (layout) =>
    session(layout, long, async ({ page, hold, other }) => {
      await quiet(page);
      const release = hold();
      await scrollUp(page, layout, 20000);
      await quiet(page);
      await other();
      release();
      await quiet(page);
      expect(await page.getByRole('log').getByText('Turn ').count()).toBe(0);
      await page.getByRole('log').getByText('Another conversation.').waitFor();
    }),
  60000,
);

test.each(layouts)(
  'momentum that keeps arriving loads one page, which goes in when it has ended (%o)',
  (layout) =>
    session(layout, long, async ({ page, older }) => {
      await quiet(page);
      const opened = older();
      const count = () => page.locator('[id^="transcript-"]').count();
      const shown = await count();
      await area(page).evaluate((element) => {
        element.scrollTop = element.clientHeight / 2;
      });
      await page.mouse.move(layout.width / 2, layout.height / 3);
      for (let step = 0; step < 30; step++) {
        await page.mouse.wheel(0, -40);
        await page.waitForTimeout(40);
      }
      expect(await count()).toBe(shown);
      await quiet(page);
      expect(await count()).toBeGreaterThan(shown);
      expect(older()).toBe(opened + 1);
    }),
  60000,
);

test(
  'older messages wait while a finger rests on the transcript',
  () =>
    session(layouts[0]!, long, async ({ page, older }) => {
      await quiet(page);
      const opened = older();
      const count = () => page.locator('[id^="transcript-"]').count();
      const shown = await count();
      await area(page).evaluate((element) => {
        element.scrollTop = element.clientHeight / 2;
      });
      const client = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
        client.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: y === undefined ? [] : [{ x: 195, y }],
        });
      await touch('touchStart', 300);
      for (let y = 320; y <= 500; y += 20) await touch('touchMove', y);
      await quiet(page);
      expect(older()).toBe(opened + 1);
      expect(await count()).toBe(shown);
      await touch('touchEnd');
      await quiet(page);
      expect(await count()).toBeGreaterThan(shown);
      expect(older()).toBe(opened + 1);
    }),
  60000,
);

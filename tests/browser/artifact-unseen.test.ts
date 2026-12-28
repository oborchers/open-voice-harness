import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserType, Locator, Page } from 'playwright';
import { chromium, webkit } from './engines';
import {
  fixture,
  gone,
  headKey,
  layouts,
  panelOf,
  screenshots,
  visit,
  type Layout,
} from './artifact-fixture';

const rows = Array.from({ length: 40 }, (_, row) => `Row ${row + 1}: two people dig, one waters.`);
const wording = ['```\nwater, then wait\n```', ...rows].join('\n\n');

/** The model puts another number of people into one row. */
const people = (row: number, from = 'two', to = 'three') => [
  { old: `Row ${row}: ${from} people`, new: `Row ${row}: ${to} people` },
];

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Never true: ${check.toString()}`);
    await Bun.sleep(20);
  }
}

type Stage = Awaited<ReturnType<typeof start>>;

/** A call in which the model has opened the text and this screen has shown it. */
async function start(engine: BrowserType, layout: Layout) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-'));
  const made = fixture(home, wording);
  const browser = await engine.launch();
  const page = await visit(browser, made.runtime.url, layout);
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
  while (!made.gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
  await made.show('show');
  const panel = panelOf(page);
  await panel.waitFor();
  const session = made.runtime.messages.ports.sessionId;
  const { id } = made.runtime.store.artifacts.current(session)!;
  const data = () => made.runtime.store.artifacts.get(session, id)!.data;
  let edits = 0;
  return {
    ...made,
    page,
    panel,
    session,
    id,
    data,
    // Found by its element, because a dialog hides everything else from a search by role.
    area: page.locator('section[aria-labelledby] div[tabindex="0"]').first(),
    changed: panel.locator('[data-changed]'),
    showChange: panel.getByRole('button', { name: 'Show change' }),
    seen: (revision: number) => until(() => data().seenRevision === revision),
    edit: (changes: ReturnType<typeof people>) =>
      made.use(`edit${++edits}`, { action: 'edit', id, revision: data().revision, edits: changes }),
    close: async () => {
      await panel.getByRole('button', { name: 'Close text' }).click();
      await gone(panel);
    },
    reopen: async () => {
      await page.getByRole('button', { name: /Park trees.*Open text/ }).click();
      await panel.waitFor();
    },
    end: async () => {
      await browser.close();
      made.runtime.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Where the marked block lies in the scrolling text. */
const place = (changed: Locator) =>
  changed.evaluate((node) => {
    const area = node.closest('div[tabindex="0"]')!.getBoundingClientRect();
    const block = node.getBoundingClientRect();
    return {
      inside: block.top >= area.top - 1 && block.bottom <= area.bottom + 1,
      offCentre: Math.abs((block.top + block.bottom - area.top - area.bottom) / 2),
      fromTop: block.top - area.top,
    };
  });

const glows = async (area: Locator) => (await area.getAttribute('data-glow')) !== null;

/** The user scrolls by hand. A phone says so with a touch, which WebKit cannot swipe in a test. */
async function scrollByHand(page: Page, area: Locator, layout: Layout, top: number) {
  if (layout.device === 'desktop') {
    await area.hover();
    const from = await area.evaluate((node) => node.scrollTop);
    await page.mouse.wheel(0, top - from);
  } else {
    await area.evaluate((node, to) => {
      node.dispatchEvent(new Event('touchstart', { bubbles: true }));
      node.scrollTop = to;
    }, top);
  }
  await until(async () => Math.abs((await area.evaluate((node) => node.scrollTop)) - top) < 2);
  // The scroll event of that step follows with the next frame.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))),
  );
}

async function shots(stage: Stage, name: string, engine: BrowserType, { width, height }: Layout) {
  if (!screenshots) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await stage.page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    // The colours of the keys change over a moment.
    await stage.page.waitForTimeout(400);
    await stage.page.screenshot({
      path: join(screenshots, `${name}-${width}x${height}-${colorScheme}-${engine.name()}.png`),
    });
  }
}

async function opensAtTheChange(stage: Stage, engine: BrowserType, layout: Layout) {
  await stage.seen(1);
  await stage.close();
  await stage.edit(people(25));
  await stage.reopen();
  await stage.changed.waitFor();
  expect(await stage.changed.textContent()).toContain('three people');
  await until(() => glows(stage.area));
  const centred = await place(stage.changed);
  expect(centred.inside).toBe(true);
  expect(centred.offCentre).toBeLessThan(20);
  await shots(stage, 'reopened', engine, layout);
  await stage.seen(2);
  // The model's change is no entry of the inbox.
  expect(stage.runtime.store.inbox.unreadTexts(stage.session, 10, 0)).toEqual([]);

  // A reload after the look marks nothing.
  await stage.page.reload();
  await stage.panel.waitFor();
  await Bun.sleep(600);
  expect(await stage.changed.count()).toBe(0);
  expect(await stage.area.evaluate((node) => node.scrollTop)).toBe(0);
}

/** A paragraph that is higher than the text area starts at the top of it. */
async function longParagraphStartsAtTheTop(stage: Stage) {
  await stage.seen(1);
  await stage.close();
  const long = 'Dig a wide hole and water it well. '.repeat(80);
  await stage.edit([{ old: rows[19]!, new: long }]);
  await stage.reopen();
  await stage.changed.waitFor();
  await until(async () => Math.abs((await place(stage.changed)).fromTop) < 2);
  await stage.seen(2);
}

async function ownScrollingStays(stage: Stage, engine: BrowserType, layout: Layout) {
  const { page, area, changed, showChange } = stage;
  await stage.seen(1);
  // A jump of OVH itself is no scrolling of the user, so the next change jumps again.
  await stage.edit(people(35));
  await stage.seen(2);
  await stage.edit(people(3));
  await stage.seen(3);
  expect((await place(changed)).inside).toBe(true);
  expect(await showChange.count()).toBe(0);

  await scrollByHand(page, area, layout, 100);
  await stage.edit(people(30));
  await showChange.waitFor();
  await Bun.sleep(600);
  expect(await area.evaluate((node) => node.scrollTop)).toBe(100);
  expect(stage.data().seenRevision).toBe(3);
  expect(await glows(area)).toBe(false);
  await shots(stage, 'show-change', engine, layout);

  await showChange.click();
  await until(() => glows(area));
  expect((await place(changed)).inside).toBe(true);
  await stage.seen(4);
  await showChange.waitFor({ state: 'detached' });

  // Reading there by hand counts as well as the key.
  await scrollByHand(page, area, layout, 0);
  await stage.edit(people(38));
  await showChange.waitFor();
  const end = await area.evaluate((node) => node.scrollHeight - node.clientHeight);
  await scrollByHand(page, area, layout, end);
  await stage.seen(5);
  await showChange.waitFor({ state: 'detached' });

  // Taking a change back is asked for, so it leads there although the user had scrolled.
  await scrollByHand(page, area, layout, 0);
  await (await headKey(page, stage.panel, 'Undo last change')).click();
  await stage.seen(6);
  expect((await place(changed)).inside).toBe(true);
}

const visibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

async function hiddenAndCoveredStayUnseen(stage: Stage) {
  const { page, panel, area } = stage;
  await stage.seen(1);
  // With motion, so that the fade itself shows whether it started.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const fades = () => stage.changed.evaluate((node) => node.getAnimations().length);
  const stays = async (revision: number) => {
    await Bun.sleep(700);
    expect(stage.data().seenRevision).toBe(revision);
    expect(await area.getAttribute('data-glow')).toBeNull();
  };
  await visibility(page, 'hidden');
  await stage.edit(people(2));
  await until(() => stage.changed.count().then((count) => count === 1));
  await stays(1);
  expect(await fades()).toBe(0);
  await visibility(page, 'visible');
  await stage.seen(2);
  await until(async () => (await fades()) === 1);

  await (await headKey(page, panel, 'Delete text')).click();
  const question = page.getByRole('alertdialog');
  await question.waitFor();
  await stage.edit(people(3));
  await stays(2);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await stage.seen(3);

  await panel.getByRole('button', { name: 'Enlarge code' }).click();
  const enlarged = page.getByRole('dialog', { name: 'Code' });
  await enlarged.waitFor();
  await stage.edit(people(4));
  await stays(3);
  await enlarged.getByRole('button', { name: 'Close' }).click();
  await stage.seen(4);
}

for (const engine of [chromium, webkit])
  for (const layout of layouts) {
    const where = `on ${layout.device}, ${engine.name()}`;
    const run = async (scenario: (stage: Stage) => Promise<void>) => {
      const stage = await start(engine, layout);
      try {
        await scenario(stage);
      } finally {
        await stage.end();
      }
    };
    test(
      `a change of a closed text comes into view when it opens ${where}`,
      () => run((stage) => opensAtTheChange(stage, engine, layout)),
      60_000,
    );
    test(
      `a long changed paragraph starts at the top ${where}`,
      () => run(longParagraphStartsAtTheTop),
      60_000,
    );
    test(
      `after own scrolling nothing jumps until Show change ${where}`,
      () => run((stage) => ownScrollingStays(stage, engine, layout)),
      60_000,
    );
    test(
      `a hidden or covered text stays unseen ${where}`,
      () => run(hiddenAndCoveredStayUnseen),
      60_000,
    );
    test(
      `a text never on screen opens at its top ${where}`,
      () =>
        run(async (stage) => {
          const { runtime, send, session, page } = stage;
          const made = await send('v1/artifacts', 'POST', {
            conversation_id: runtime.store.session(session).conversationId,
            title: 'Invitation',
            text: wording,
          });
          const { id } = (await made.json()) as { id: string };
          const patch = { revision: 1, edits: people(30) };
          expect((await send(`v1/artifacts/${id}`, 'PATCH', patch)).status).toBe(200);
          await stage.close();
          await page.getByRole('button', { name: /Invitation.*Open text/ }).click();
          const added = page.getByRole('region', { name: 'Invitation' });
          await added.waitFor();
          await Bun.sleep(400);
          const area = added.locator('div[tabindex="0"]').first();
          expect(await area.evaluate((node) => node.scrollTop)).toBe(0);
          expect(await added.locator('[data-changed]').count()).toBe(0);
        }),
      60_000,
    );
  }

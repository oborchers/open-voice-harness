import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { chromium, webkit } from './engines';
import { fixture, gone, liveKey, panelOf, visit } from './artifact-fixture';
import { reachable } from './file-fixture';

const sizes = [
  { width: 390, height: 664 },
  { width: 390, height: 844 },
] as const;
type Size = (typeof sizes)[number];

const question = 'Should the van come at nine?';
const covered = (part: Locator) => part.evaluate((node) => !!node.closest('[inert]'));
const box = async (part: Locator) => (await part.boundingBox())!;

/** The sheet lies over header and input line and ends at the foot of the screen with the call. */
async function fillsTheScreen(page: Page, { width, height }: Size) {
  const panel = panelOf(page);
  expect(await box(panel)).toMatchObject({ x: 0, y: 0, width });
  for (const part of ['main > header', 'textarea'])
    expect(await covered(page.locator(part))).toBe(true);
  // One low row of head, then the text.
  expect((await box(panel.locator('.sheet-scroll'))).y).toBeLessThanOrEqual(52);
  const bar = await box(page.locator('section[aria-label="Current call"]:not([inert] *)'));
  expect(Math.round(bar.y + bar.height)).toBe(height);
  expect(bar.height).toBeLessThanOrEqual(56);
  for (const name of ['Mute microphone', 'End call']) {
    const key = liveKey(page, name);
    expect(await reachable(key)).toBe(true);
    const size = await box(key);
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  }
}

/** A question that arrives while the text is read shows on it, and one tap leads there. */
async function leadsToTheQuestion(page: Page) {
  const hint = page.locator('button:not([inert] *)', { hasText: 'Waiting for an answer' });
  await hint.tap();
  const tasks = page.getByRole('dialog', { name: 'Tasks' });
  await tasks.getByText(question).waitFor();
  await page.goBack();
  await gone(tasks);
  await panelOf(page).waitFor();
}

for (const engine of [chromium, webkit])
  for (const size of sizes)
    test(`a text fills the phone and keeps the call in reach in ${engine.name()} at ${size.width}x${size.height}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-artifact-sheet-'));
      const { runtime, gpt, show, send } = fixture(home);
      const browser = await engine.launch();
      const sent = async (type: string) => {
        while (!gpt.requests.some((request) => request['type'] === type)) await Bun.sleep(20);
      };
      try {
        const page = await visit(browser, runtime.url, size);
        page.setDefaultTimeout(7500);
        await page.getByRole('button', { name: 'Start conversation', exact: true }).tap();
        await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
        await sent('session.start');
        const field = page.locator('textarea');
        await field.fill('Ask about the oak');

        await show('show');
        const panel = panelOf(page);
        await panel.waitFor();
        await fillsTheScreen(page, size);

        const asked = await send('v1/messages/ask', 'POST', {
          question,
          sender: 'content-agent',
          idempotency_key: 'van',
          wait_seconds: 0,
        });
        expect(asked.status).toBe(200);
        await leadsToTheQuestion(page);

        await liveKey(page, 'End call').tap();
        await page.locator('section[aria-label="Current call"]').waitFor({ state: 'detached' });
        await sent('session.close');
        expect(await panel.isVisible()).toBe(true);

        await panel.getByRole('button', { name: 'Close text' }).tap();
        await gone(panel);
        expect(await field.inputValue()).toBe('Ask about the oak');
        expect(await reachable(field)).toBe(true);
        expect(await covered(page.locator('main > header'))).toBe(false);
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 60_000);

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type BrowserType, type Locator, type Page } from 'playwright';
import { fixture, panelOf, screenshots, visit, type Layout } from './artifact-fixture';

const layouts = [
  { device: 'phone', width: 390, height: 844 },
  // With the bars of a browser.
  { device: 'phone', width: 390, height: 664 },
  { device: 'desktop', width: 1440, height: 900 },
] as const;
type Size = (typeof layouts)[number];

const block = (value: object) => `\`\`\`ovh-steps\n${JSON.stringify(value)}\n\`\`\``;
const way = {
  nodes: {
    you: 'You',
    voice: 'OVH voice',
    tool: 'Your own tool',
    box: 'Mailbox',
    agent: 'Session',
  },
  steps: [
    {
      title: 'You say the task',
      text: 'You tell the call what a session is to do.',
      flows: ['you>voice: task, spoken'],
    },
    {
      title: 'Before: through your tool',
      text: 'OVH reaches no session by itself.',
      flows: ['voice>tool: task', 'tool>agent: wakes it'],
    },
    {
      title: 'Before: the way back',
      text: 'Your tool has to bring the answer back.',
      flows: ['agent>tool: answer', 'tool>voice: answer and code'],
    },
    {
      title: 'Now the task waits in OVH',
      text: 'It waits until a session takes it.',
      flows: ['voice>box: put it in'],
      off: ['tool'],
    },
    {
      title: 'The session takes it',
      text: 'It takes the oldest task by itself.',
      flows: ['box>agent: agent_take'],
    },
    {
      title: 'The answer comes back',
      text: 'The session reports and OVH says it.',
      flows: ['agent>box: agent_report', 'box>voice: result', 'voice>you: says it'],
    },
  ],
};
// Screenshots can show another text, such as the example in the caller's own language.
const own = process.env['OVH_STEPS_TEXT'];
const wording = own ? readFileSync(own, 'utf8') : `# The way of a task\n\n${block(way)}`;

/** Eight nodes with long names, arrows over several rows, within a row and back. */
const crowded = block({
  nodes: Object.fromEntries(
    Array.from({ length: 8 }, (_, n) => [`n${n}`, `Service number ${n} with a long name`]),
  ),
  steps: [
    { title: 'Fan out', flows: ['n0>n1', 'n0>n2', 'n0>n3', 'n0>n4'] },
    { title: 'Further', flows: ['n1>n5', 'n5>n6', 'n6>n7', 'n0>n7: far away'] },
    { title: 'Back and across', flows: ['n7>n0: all the way back', 'n2>n1', 'n3>n4', 'n5>n1'] },
  ],
});

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Never true: ${check.toString()}`);
    await Bun.sleep(20);
  }
}

type Stage = Awaited<ReturnType<typeof start>>;

async function start(engine: BrowserType, layout: Size) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-steps-'));
  const made = fixture(home, wording);
  const browser = await engine.launch();
  const page = await visit(browser, made.runtime.url, layout as Layout);
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
  while (!made.gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
  await made.show('show');
  const panel = panelOf(page);
  await panel.locator('.steps').waitFor();
  const session = made.runtime.messages.ports.sessionId;
  const { id } = made.runtime.store.artifacts.current(session)!;
  return {
    ...made,
    browser,
    page,
    panel,
    id,
    data: () => made.runtime.store.artifacts.get(session, id)!.data,
    area: page.locator('section[aria-labelledby] div[tabindex="0"]').first(),
    end: async () => {
      await browser.close();
      made.runtime.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

const counter = (scope: Locator) => scope.locator('.steps [role="status"]').textContent();
const tap = (scope: Locator, name: string) => scope.getByRole('button', { name }).click();

/** What is wrong with the picture as the browser laid it out. */
const faults = (map: Locator) =>
  map.evaluate((root) => {
    const found: string[] = [];
    const origin = root.getBoundingClientRect();
    const nodes = [...root.querySelectorAll<HTMLElement>('[data-node]')].map((node) => {
      const box = node.getBoundingClientRect();
      return {
        id: node.dataset['node']!,
        left: box.left - origin.left,
        right: box.right - origin.left,
        top: box.top - origin.top,
        bottom: box.bottom - origin.top,
        wide: node.scrollWidth > node.clientWidth,
      };
    });
    for (const [at, a] of nodes.entries()) {
      if (a.wide) found.push(`${a.id} cuts its name`);
      if (a.left < -0.5 || a.right > origin.width + 0.5) found.push(`${a.id} leaves the picture`);
      for (const b of nodes.slice(at + 1))
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
          found.push(`${a.id} overlaps ${b.id}`);
    }
    for (const path of root.querySelectorAll<SVGPathElement>('[data-arrow]')) {
      const ends = path.dataset['arrow']!.split('>');
      for (let part = 0; part <= path.getTotalLength(); part += 2) {
        const { x, y } = path.getPointAtLength(part);
        const hit = nodes.find(
          (node) =>
            !ends.includes(node.id) &&
            x > node.left + 1 &&
            x < node.right - 1 &&
            y > node.top + 1 &&
            y < node.bottom - 1,
        );
        if (hit) found.push(`${path.dataset['arrow']} crosses ${hit.id}`);
      }
    }
    return [...new Set(found)];
  });

const sideways = (area: Locator) => area.evaluate((node) => node.scrollWidth - node.clientWidth);

async function shots(page: Page, name: string, engine: BrowserType, { width, height }: Size) {
  if (!screenshots) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    // The colours of the keys change over a moment.
    await page.waitForTimeout(400);
    await page.screenshot({
      path: join(screenshots, `${name}-${width}x${height}-${colorScheme}-${engine.name()}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** Through every step, each drawn without a fault. */
async function walks(stage: Stage, engine: BrowserType, layout: Size) {
  const { panel, area, page } = stage;
  const map = panel.locator('.steps-map');
  const total = Number(/of (\d+)/.exec((await counter(panel))!)![1]);
  for (let step = 1; step <= total; step++) {
    if (step > 1) await tap(panel, 'Next step');
    expect(await counter(panel)).toStartWith(`Step ${step} of ${total}:`);
    await until(async () => (await map.locator('[data-arrow]').count()) > 0);
    expect(await faults(map)).toEqual([]);
    expect(await sideways(area)).toBeLessThanOrEqual(0);
    await shots(page, `step-${step}`, engine, layout);
  }
  await until(() => stage.data().place?.step === total);
}

/** Without the words the whole picture is in sight, also in a low window. */
async function hidesWords(stage: Stage, engine: BrowserType, layout: Size) {
  const { panel, area, page } = stage;
  await area.evaluate((node) => (node.scrollTop = 0));
  await tap(panel, 'Hide text');
  await panel.locator('.steps-legend').waitFor();
  await area.evaluate((node) => (node.scrollTop = 0));
  const view = (await area.boundingBox())!;
  const picture = (await panel.locator('.steps-map').boundingBox())!;
  expect(picture.y + picture.height).toBeLessThanOrEqual(view.y + view.height + 1);
  await shots(page, 'text-off', engine, layout);
  await tap(panel, 'Show text');
}

async function enlarges(stage: Stage, engine: BrowserType, layout: Size) {
  const { panel, page } = stage;
  await tap(panel, 'Hide text');
  await tap(panel, 'Enlarge diagram');
  const dialog = page.getByRole('dialog', { name: 'Diagram' });
  // A straight arrow has no area, so it never counts as visible.
  await dialog.locator('[data-arrow]').first().waitFor({ state: 'attached' });
  expect(await faults(dialog.locator('.steps-map'))).toEqual([]);
  await shots(page, 'enlarged', engine, layout);
  await tap(dialog, 'Previous step');
  await until(async () => (await counter(dialog))!.startsWith('Step 5 of'));
  await tap(dialog, 'Close');
  await dialog.waitFor({ state: 'detached' });
  expect(await counter(panel)).toStartWith('Step 5 of');
  await tap(panel, 'Show text');
}

/** A second screen follows a tap and keeps the place where it reads. */
async function followsElsewhere(stage: Stage, layout: Size) {
  const { browser, runtime, panel } = stage;
  const other = await visit(browser, runtime.url, layout as Layout);
  const there = panelOf(other);
  await there.locator('.steps').waitFor();
  await until(async () => (await counter(there))!.startsWith('Step 5 of'));
  const area = other.locator('section[aria-labelledby] div[tabindex="0"]').first();
  const top = () => area.evaluate((node) => node.scrollTop);
  await area.evaluate((node) => (node.scrollTop = node.scrollHeight));
  const before = await top();
  await tap(panel, 'Previous step');
  await until(async () => (await counter(there))!.startsWith('Step 4 of'));
  await Bun.sleep(300);
  // A shorter step can only pull the end of the text back, never up to the picture.
  const height = await area.evaluate((node) => node.scrollHeight - node.clientHeight);
  expect(await top()).toBeGreaterThanOrEqual(Math.min(before, height) - 1);
  await tap(panel, 'Next step');
  await until(async () => (await counter(there))!.startsWith('Step 5 of'));
  await other.close();
}

/** The server holds the step, and another agent can move it. */
async function keepsTheStep(stage: Stage) {
  const { page, panel, send, id } = stage;
  await until(() => stage.data().place?.step === 5);
  const { revision } = stage.data();
  await page.reload();
  await panel.locator('.steps').waitFor();
  expect(await counter(panel)).toStartWith('Step 5 of');
  expect((await send(`v1/artifacts/${id}/open`, 'POST', { step: 2 })).status).toBe(200);
  await until(async () => (await counter(panel))!.startsWith('Step 2 of'));
  expect(stage.data().revision).toBe(revision);
}

async function drawsACrowd(stage: Stage, engine: BrowserType, layout: Size) {
  const { panel, send, id, area, page } = stage;
  const patch = { revision: stage.data().revision, text: crowded };
  expect((await send(`v1/artifacts/${id}`, 'PATCH', patch)).status).toBe(200);
  const map = panel.locator('.steps-map');
  await until(async () => (await map.locator('[data-node]').count()) === 8);
  await tap(panel, 'Previous step');
  for (let step = 1; step <= 3; step++) {
    if (step > 1) await tap(panel, 'Next step');
    await until(async () => (await counter(panel))!.startsWith(`Step ${step} of 3`));
    await Bun.sleep(100);
    expect(await faults(map)).toEqual([]);
    expect(await sideways(area)).toBeLessThanOrEqual(0);
  }
  await shots(page, 'crowded', engine, layout);
}

/** A dot runs along the arrow, and nothing moves with reduced motion. */
async function moves(stage: Stage) {
  const { page, panel } = stage;
  const dot = panel.locator('.steps-dot').first();
  await until(async () => (await panel.locator('.steps-dot').count()) > 0);
  expect(await dot.evaluate((node) => getComputedStyle(node).display)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await tap(panel, 'Replay step');
  expect(await dot.evaluate((node) => getComputedStyle(node).animationName)).toBe('steps-travel');
  await page.emulateMedia({ reducedMotion: 'reduce' });
}

for (const engine of [chromium, webkit])
  for (const layout of layouts)
    test(`a diagram is walked through at ${layout.width}x${layout.height}, ${engine.name()}`, async () => {
      const stage = await start(engine, layout);
      try {
        await moves(stage);
        await walks(stage, engine, layout);
        await hidesWords(stage, engine, layout);
        await enlarges(stage, engine, layout);
        await until(() => stage.data().place?.step === 5);
        await followsElsewhere(stage, layout);
        await keepsTheStep(stage);
        await drawsACrowd(stage, engine, layout);
      } finally {
        await stage.end();
      }
    }, 90_000);

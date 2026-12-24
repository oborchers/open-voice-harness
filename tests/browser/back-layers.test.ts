import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { conversationId } from '@ovh/core';
import type { LiveSocketFactory, ModelStep, SessionId } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, httpPeer, put, workspace } from '../integration/mcp-helpers';
import { localMediaPeer } from './rtc-peer';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

const alpha = 'Alpha opening line';
const beta = 'Beta opening line';
const phone = { width: 390, height: 844 };
const config = `[auth]
mode="none"
[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="webrtc"
responsesModel="fake"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`;

/** A provider that accepts every session, so a call can start without a network. */
const liveSockets: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        return true;
      },
      close: () => events.closed(),
    };
  },
};

const call = (name: string, input: { [key: string]: string | null }): ModelStep => ({
  text: '',
  finish: 'tools',
  toolCalls: [{ id: name, name, input }],
});

/** Alpha and beta in one folder; beta holds a picture, so it has files and an image view. */
async function start(browser: Browser) {
  const options = workspace(config);
  const drawing = await browser.newPage({ viewport: { width: 200, height: 120 } });
  await localMediaPeer(drawing);
  await drawing.setContent('<body style="background:#3b6fd4">Fixture</body>');
  const data = (await drawing.screenshot()).toString('base64');
  await drawing.close();
  const peer = httpPeer({
    tools: [{ name: 'capture', inputSchema: { type: 'object', additionalProperties: false } }],
    result: { content: [{ type: 'image', data, mimeType: 'image/png' }] },
  });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.demo]\ntransport="http"\nurl="${peer.url}"\n`,
  );
  const steps = [
    call('mcp_discover', { server: 'demo', cursor: null }),
    call('mcp_call', { name: 'demo__capture', arguments: '{}' }),
  ];
  const app = startTestRuntime(options, {
    liveSockets,
    liveModelGet: () => Promise.resolve({ data: [] }),
    textModel: {
      turn: () =>
        Promise.resolve(steps.shift() ?? { text: 'Done.', toolCalls: [], finish: 'stop' }),
    },
  });
  cleanup.push(() => app.close());
  const a = app.store.conversations.selected(options.cwd)!;
  const b = app.store.create(options.cwd).id;
  app.store.transcript(a, { role: 'user', text: alpha, origin: 'typed', hearing: 'received' });
  const address = (id: SessionId) => new URL(`/c/${conversationId(id)}`, app.url).href;
  const sent = await fetch(new URL(`/v1/conversations/${conversationId(b)}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text: beta }),
  });
  expect(sent.status).toBe(200);
  return { a: address(a), b: address(b) };
}

const drawer = (page: Page) => page.getByRole('dialog', { name: 'Conversations' });
const fullscreen = (page: Page) => page.getByRole('region', { name: 'Full screen call' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const back = (page: Page) => page.evaluate(() => history.back());
const forward = (page: Page) => page.evaluate(() => history.forward());
/** Lets a traversal that should not happen show itself. */
const settle = (page: Page) => page.waitForTimeout(150);

async function choose(page: Page, title: string) {
  await button(page, 'Show conversations').click();
  await drawer(page).getByRole('button', { name: title, exact: true }).click();
  await drawer(page).waitFor({ state: 'detached' });
}

async function more(page: Page, item: string) {
  await page.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
}

/** A phone with alpha behind it in history and beta in view. */
async function visit(browser: Browser, a: string, b: string) {
  const context = await browser.newContext({ viewport: phone, isMobile: true, hasTouch: true });
  await localMediaPeer(context);
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(a);
  await page.getByText(alpha).first().waitFor();
  await choose(page, beta);
  await page.waitForURL(b);
  return { page, errors };
}

interface Layer {
  name: string;
  open: (page: Page) => Promise<unknown>;
  content: (page: Page) => ReturnType<Page['getByRole']>;
  close: (page: Page) => Promise<unknown>;
}

const dialog = (name: string) => (page: Page) => page.getByRole('dialog', { name, exact: true });
const layers: Layer[] = [
  {
    name: 'conversation drawer',
    open: (page) => button(page, 'Show conversations').click(),
    content: dialog('Conversations'),
    close: (page) => page.keyboard.press('Escape'),
  },
  ...['Inbox', 'Tasks', 'Texts and files'].map((name) => ({
    name,
    open: (page: Page) => more(page, name),
    content: dialog(name),
    close: (page: Page) => dialog(name)(page).getByRole('button', { name: 'Back' }).click(),
  })),
  {
    name: 'usage',
    open: (page) => more(page, 'Usage'),
    content: dialog('Call cost'),
    close: (page) => dialog('Call cost')(page).getByRole('button', { name: 'Back' }).click(),
  },
  {
    name: 'image view',
    open: (page) => button(page, 'Open image.png').click(),
    content: dialog('image.png'),
    close: (page) => dialog('image.png')(page).getByRole('button', { name: 'Close' }).click(),
  },
  {
    name: 'dialog',
    open: async (page) => {
      await button(page, 'Conversation menu').click();
      await page.getByRole('menuitem', { name: 'Rename' }).click();
    },
    content: dialog('Rename conversation'),
    close: (page) => page.keyboard.press('Escape'),
  },
];

test('Back closes the top layer on a phone and leaves no empty step behind', async () => {
  const browser = await chromium.launch();
  cleanup.push(() => void browser.close());
  const { a, b } = await start(browser);
  const { page, errors } = await visit(browser, a, b);
  for (const layer of layers) {
    await layer.open(page);
    await layer.content(page).waitFor();
    await back(page);
    await layer.content(page).waitFor({ state: 'detached' });
    await settle(page);
    expect([layer.name, page.url()]).toEqual([layer.name, b]);
    // Closed by its own control, the next Back is the one to the conversation before.
    await layer.open(page);
    await layer.content(page).waitFor();
    await layer.close(page);
    await layer.content(page).waitFor({ state: 'detached' });
    await settle(page);
    await back(page);
    await page.waitForURL(a);
    await forward(page);
    await page.waitForURL(b);
    await settle(page);
    expect([layer.name, await layer.content(page).count()]).toEqual([layer.name, 0]);
  }
  expect(errors).toEqual([]);
}, 90_000);

test('the drawer, stacked dialogs, reloads and menus keep the history straight', async () => {
  const browser = await chromium.launch();
  cleanup.push(() => void browser.close());
  const { a, b } = await start(browser);
  const { page, errors } = await visit(browser, a, b);

  // A dialog over the drawer closes first, then the drawer.
  await button(page, 'Show conversations').click();
  await drawer(page)
    .getByRole('button', { name: `Options for ${beta}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await dialog('Rename conversation')(page).waitFor();
  await back(page);
  await dialog('Rename conversation')(page).waitFor({ state: 'detached' });
  await settle(page);
  expect([await drawer(page).count(), page.url()]).toEqual([1, b]);
  await back(page);
  await drawer(page).waitFor({ state: 'detached' });
  expect(page.url()).toBe(b);

  // Choosing in the drawer replaces its entry; choosing what is in view adds none.
  await choose(page, alpha);
  await page.waitForURL(a);
  await back(page);
  await page.waitForURL(b);
  await choose(page, beta);
  await settle(page);
  await back(page);
  await page.waitForURL(a);
  await forward(page);
  await page.waitForURL(b);

  // Forward after Back opens nothing.
  await more(page, 'Tasks');
  await dialog('Tasks')(page).waitFor();
  await back(page);
  await dialog('Tasks')(page).waitFor({ state: 'detached' });
  await forward(page);
  await settle(page);
  expect([await page.getByRole('dialog').count(), page.url()]).toEqual([0, b]);
  await back(page);
  await page.waitForURL(a);
  await forward(page);
  await page.waitForURL(b);

  // A reload with an open layer, then Back reaches the conversation before.
  await button(page, 'Show conversations').click();
  await drawer(page).waitFor();
  await page.reload();
  await page.getByText(beta).first().waitFor();
  await settle(page);
  expect(await page.getByRole('dialog').count()).toBe(0);
  await back(page);
  await page.waitForURL(a);
  await forward(page);
  await page.waitForURL(b);

  // Settings opened from the drawer lead back in one step.
  await button(page, 'Show conversations').click();
  await drawer(page).getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Voice and preferences' }).click();
  await page.waitForURL(/\/settings$/);
  await back(page);
  await page.waitForURL(b);
  await back(page);
  await page.waitForURL(a);
  await forward(page);
  await page.waitForURL(b);

  // Deleting the conversation in view replaces it below the dialog, never leaving it behind.
  await button(page, 'Show conversations').click();
  await drawer(page)
    .getByRole('button', { name: `Options for ${beta}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  await settle(page);
  await back(page);
  await page.waitForURL(a);
  await forward(page);
  await page.waitForURL((url) => url.pathname === '/');

  // A menu has no entry of its own; it closes when Back changes the view.
  await page.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menu').waitFor();
  await back(page);
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.waitForURL(a);
  expect(errors).toEqual([]);
}, 90_000);

test('the full screen call closes on Back or with the call, which Back never ends', async () => {
  const browser = await chromium.launch();
  cleanup.push(() => void browser.close());
  const { a, b } = await start(browser);
  const { page, errors } = await visit(browser, a, b);
  await button(page, 'Start call').click();
  await button(page, 'Full screen call').click();
  await fullscreen(page).waitFor();
  await back(page);
  await fullscreen(page).waitFor({ state: 'detached' });
  await settle(page);
  expect(page.url()).toBe(b);
  await button(page, 'Full screen call').click();
  await fullscreen(page).getByRole('button', { name: 'Back to conversation' }).click();
  await fullscreen(page).waitFor({ state: 'detached' });
  await settle(page);
  await back(page);
  await page.waitForURL(a);
  expect(await button(page, 'End call').count()).toBe(1);
  await forward(page);
  await page.waitForURL(b);
  // Ended from the page itself, the layer is gone without an empty step.
  await button(page, 'Full screen call').click();
  await fullscreen(page).getByRole('button', { name: 'End call', exact: true }).click();
  await fullscreen(page).waitFor({ state: 'detached' });
  await settle(page);
  await back(page);
  await page.waitForURL(a);
  expect(errors).toEqual([]);
}, 60_000);

test('on a wide screen side bars are no layers, the image view and dialogs are', async () => {
  const browser = await chromium.launch();
  cleanup.push(() => void browser.close());
  const { a, b } = await start(browser);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await localMediaPeer(page);
  page.setDefaultTimeout(7500);
  await page.goto(a);
  await page
    .getByRole('navigation', { name: 'Conversations' })
    .getByRole('button', { name: beta, exact: true })
    .click();
  await page.waitForURL(b);
  await button(page, 'Open image.png').click();
  await dialog('image.png')(page).waitFor();
  await back(page);
  await dialog('image.png')(page).waitFor({ state: 'detached' });
  await settle(page);
  expect(page.url()).toBe(b);
  await button(page, 'Tasks').click();
  await back(page);
  await page.waitForURL(a);
}, 60_000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserType, Page } from 'playwright';
import { chromium, webkit } from './engines';
import type {
  ConversationSelection,
  InboxStatus,
  JsonValue,
  LiveSocketFactory,
  SessionId,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { responsesPeer } from '../integration/responses-peer';

const phone = { width: 390, height: 844 };
/** No call starts here, so the voice provider stays silent. */
const silent: LiveSocketFactory = {
  open: (events) => ({ send: () => true, close: () => events.closed() }),
};

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Seen rows fixture"
conversation_titles = false
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
`,
  );
  const peer = responsesPeer();
  peer.release();
  const launch = (port: number) =>
    startTestRuntime(
      { cwd: home, home, port },
      {
        liveSockets: silent,
        textModelHttp: (_url, init) => fetch(`${peer.url}/responses`, init),
        liveModelGet: () => Promise.resolve({ data: [], models: [] }),
      },
    );
  let runtime = launch(0);
  const url = new URL(runtime.url);
  const token = createToken({ home, cwd: home }, 'report-agent');
  const send = async (path: string, method: string, body?: JsonValue, bearer?: string) => {
    const response = await fetch(new URL(path, url), {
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
  const { conversation } = (await send('v1/conversations', 'POST')) as ConversationSelection;
  const session = conversation.id.replace(/^conv_/, 'ses_') as SessionId;
  let jobs = 0;
  return {
    url: new URL(`c/${conversation.id}`, url).href,
    stop: () => runtime.close(),
    restart: () => {
      runtime = launch(Number(url.port));
    },
    close() {
      runtime.close();
      peer.close();
    },
    status: async () => (await send('v1/inbox/status', 'GET')) as InboxStatus,
    unread: async () =>
      ((await send('v1/inbox/status', 'GET')) as InboxStatus).counts.result.unread,
    markUnread: (id: string, readRevision: number) =>
      send(`v1/inbox/${id}/read-state`, 'PUT', { readRevision, readState: 'unread' }),
    text: (title: string) =>
      send(
        'v1/artifacts',
        'POST',
        { conversation_id: conversation.id, title, text: 'A text above the history.' },
        token,
      ),
    filler(lines: number) {
      for (let line = 1; line <= lines; line++)
        runtime.store.transcript(session, {
          role: 'user',
          text: `Line ${line}`,
          origin: 'typed',
          hearing: 'received',
        });
    },
    /** A task of an agent ends and shows in the row of the tool that started it. */
    agentResult() {
      const id = parseId('task', 'task_00000000000000000000000001');
      const callId = parseId('call', 'call_00000000000000000000000099');
      runtime.store.putRecord({
        id,
        sessionId: session,
        conversationId: conversation.id,
        state: 'completed',
        data: { agent: 'worker', title: 'Count the boxes', finishedAt: new Date().toISOString() },
      });
      const add = (kind: 'agent_call' | 'agent_result', state: 'running' | 'completed') =>
        runtime.store.transcript(session, {
          role: 'agent',
          origin: 'agent',
          hearing: 'received',
          taskId: id,
          text: kind === 'agent_result' ? 'Twelve boxes.' : '',
          toolEvent: { kind, state, tool: 'agent_status', source: 'worker', callId },
        })!;
      add('agent_call', 'running');
      return { id, callId, revision: add('agent_result', 'completed').sequence };
    },
    /** A job on a remote server answers while no call is running. */
    result() {
      const job = ++jobs;
      const callId = parseId('call', `call_${String(job).padStart(26, '0')}`);
      runtime.store.putRecord({
        id: callId,
        sessionId: session,
        state: 'succeeded',
        data: {
          scope: 'live:1',
          providerCallId: `job-${job}`,
          providerGen: 1,
          name: 'send_to_session',
          input: {},
          remoteTask: {
            server: 'relay',
            endpoint: 'relay',
            account: 'relay',
            tool: 'send_to_session',
            state: 'completed',
            taskId: `remote-${job}`,
            createdAt: new Date().toISOString(),
          },
        },
      });
      const entry = runtime.store.transcript(session, {
        role: 'agent',
        origin: 'agent',
        hearing: 'received',
        text: `Result number ${job} is ready.`,
        toolEvent: {
          kind: 'task_reply',
          state: 'completed',
          tool: 'send_to_session',
          source: 'relay',
          callId,
        },
      })!;
      return { id: callId, revision: entry.sequence };
    },
  };
}

async function eventually(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error('Timed out');
}

/** Longer than a row has to stay in view. */
const lookedLongEnough = () => Bun.sleep(2000);

/** As when the user switches to another app and back. */
function setVisible(page: Page, visible: boolean) {
  return page.evaluate((shown) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (shown ? 'visible' : 'hidden'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
}

/** Scrolls the history to its start or end, as a finger does. */
function scrollHistory(page: Page, to: 'start' | 'end') {
  return page.locator('.fade-top').evaluate((area, end) => {
    area.dispatchEvent(new WheelEvent('wheel', { deltaY: end ? 40 : -40, bubbles: true }));
    area.scrollTop = end ? area.scrollHeight : 0;
  }, to === 'end');
}

async function seenWhileLooking(engine: BrowserType) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-seen-rows-'));
  const app = await fixture(home);
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      viewport: phone,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const reports: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/v1/inbox/seen')) reports.push(request.postData()!);
    });
    await page.goto(app.url);
    const log = page.getByRole('log');
    await page.getByRole('textbox', { name: 'Message' }).fill('Please check the boxes.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await log.getByText('Answer complete', { exact: true }).waitFor();

    // The result arrives with no call. Looking at its folded line reads it, once.
    const first = app.result();
    await eventually(async () => reports.length === 1 && (await app.unread()) === 0);
    await page.getByRole('button', { name: 'More, 1 unread' }).waitFor({ state: 'detached' });
    expect(reports.map((body) => JSON.parse(body) as unknown)).toEqual([
      { items: [{ id: first.id, readRevision: first.revision }] },
    ]);

    // The user's own "unread" holds after a reload.
    await app.markUnread(first.id, first.revision);
    await page.reload();
    await log.getByText('Message from relay').waitFor();
    await lookedLongEnough();
    expect(reports.length).toBe(2);
    expect(await app.unread()).toBe(1);
    await app.markUnread(first.id, first.revision);

    await openedToolResult(page, app, reports);
    await hiddenAndSecondDevice(page, app, await context.newPage());
    await outOfViewAndCovered(page, app);
    await serverDrop(page, app);
  } finally {
    await browser.close();
    app.close();
    rmSync(home, { recursive: true, force: true });
  }
}

type App = Awaited<ReturnType<typeof fixture>>;

/** The folded row of a tool shows a title and a state only, so the result counts once opened. */
async function openedToolResult(page: Page, app: App, reports: string[]) {
  const before = reports.length;
  const task = app.agentResult();
  const row = page.locator(`#tool-${task.callId}`);
  await row.locator('summary').waitFor();
  await lookedLongEnough();
  expect(await app.unread()).toBe(2);
  expect(reports.length).toBe(before);
  await row.locator('summary').tap();
  await eventually(async () => (await app.unread()) === 1);
  expect(JSON.parse(reports.at(-1)!) as unknown).toEqual({
    items: [{ id: task.id, readRevision: task.revision }],
  });
}

async function hiddenAndSecondDevice(page: Page, app: App, second: Page) {
  // The first result stays unread by choice, so the next one makes two.
  await setVisible(page, false);
  app.result();
  await lookedLongEnough();
  expect(await app.unread()).toBe(2);
  // Another device shows the same conversation, and the hidden one learns of it.
  await second.goto(app.url);
  await eventually(async () => (await app.unread()) === 1);
  await page.getByRole('button', { name: 'More, 1 unread' }).waitFor();
  await second.close();
  await setVisible(page, true);
}

async function outOfViewAndCovered(page: Page, app: App) {
  app.filler(30);
  await page.getByRole('log').getByText('Line 30', { exact: true }).waitFor();
  await scrollHistory(page, 'start');
  app.result();
  await lookedLongEnough();
  expect(await app.unread()).toBe(2);
  await scrollHistory(page, 'end');
  await eventually(async () => (await app.unread()) === 1);

  await app.text('Packing list');
  const panel = page.getByRole('region', { name: 'Packing list' });
  const card = page.getByRole('log').getByRole('button', { name: /Packing list/ });
  await card.or(panel).first().waitFor();
  if (!(await panel.isVisible())) await card.click();
  await panel.waitFor();
  app.result();
  await lookedLongEnough();
  expect(await app.unread()).toBe(2);
  await page.getByRole('button', { name: 'Close text' }).click();
  await panel.waitFor({ state: 'detached' });
  await scrollHistory(page, 'end');
  await eventually(async () => (await app.unread()) === 1);
}

async function serverDrop(page: Page, app: App) {
  await setVisible(page, false);
  app.result();
  await page.getByRole('log').getByText('Result number 5 is ready.').first().waitFor();
  await scrollHistory(page, 'end');
  app.stop();
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/v1/inbox/seen'),
  );
  await setVisible(page, true);
  await failed;
  app.restart();
  await eventually(async () => (await app.unread()) === 1);
}

for (const engine of [chromium, webkit])
  test(
    `a row in the open conversation counts as seen on a phone in ${engine.name()}`,
    () => seenWhileLooking(engine),
    90_000,
  );

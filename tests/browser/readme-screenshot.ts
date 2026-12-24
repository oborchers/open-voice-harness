/**
 * Renders the README screenshots of the built web app: a synthetic voice provider and a scripted
 * coding agent, so no credentials, paid calls or personal data are involved.
 * Run with `bun run generate:screenshot`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentChannelEvents, LiveSocketEvents, LiveSocketFactory } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { clock } from '../../packages/server/src/platform/runtime';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

type Ports = NonNullable<Parameters<typeof startTestRuntime>[1]>;

const root = mkdtempSync(join(tmpdir(), 'ovh-screenshot-'));
// The folder name is visible in the app, so it is a neutral one.
const cwd = join(root, 'demo-app');
mkdirSync(cwd);
const config = `config_version=1
[profile]
prompt="Demo profile"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "webrtc"
responsesModel = "demo"
[profile.dispatcher]
adapter = "openai"
model = "demo"
api_key = "env:OPENAI_API_KEY"
[profile.agents.codex]
backend = "acp"
harness = "codex"
command = "scripted-agent"
`;

let provider: LiveSocketEvents | undefined;
const say = (value: object) => provider!.message(JSON.stringify(value));
const liveSockets: LiveSocketFactory = {
  open(events) {
    provider = events;
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        if ((JSON.parse(raw) as { type: string }).type === 'session.start')
          queueMicrotask(() => say({ type: 'session.started', session: {} }));
        return true;
      },
      close: () => events.closed(),
    };
  },
};

/** Reports a plan and a running tool call, then stays busy. */
function work(agent: AgentChannelEvents): void {
  const update = (value: object) =>
    agent.line(
      JSON.stringify({
        method: 'session/update',
        params: { sessionId: 'demo', update: value },
      }),
    );
  update({
    sessionUpdate: 'plan',
    entries: [
      { content: 'Run the test suite', status: 'in_progress' },
      { content: 'Find the cause of the failure', status: 'pending' },
      { content: 'Fix it and run the tests again', status: 'pending' },
    ],
  });
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'read',
    title: 'Read package.json',
    kind: 'read',
    status: 'completed',
  });
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'test',
    title: 'bun test',
    kind: 'execute',
    status: 'in_progress',
  });
}

const processes: NonNullable<NonNullable<Ports['agents']>['processes']> = {
  open(_launch, agent) {
    return Promise.resolve({
      close: () => {},
      send(line) {
        const { id, method } = JSON.parse(line) as { id?: number; method?: string };
        if (id === undefined || !method) return;
        if (method === 'session/prompt') {
          queueMicrotask(() => work(agent));
          return;
        }
        const result =
          method === 'initialize'
            ? { protocolVersion: 1, agentInfo: { version: '2.13.0' } }
            : method === 'session/new'
              ? { sessionId: 'demo' }
              : {};
        queueMicrotask(() => agent.line(JSON.stringify({ id, result })));
      },
    });
  },
};

// A fixed demo clock for server and browser, so message times and the call timer are plausible.
let now = '2026-12-19T10:31:40.000Z';
clock.now = () => now;
async function at(page: Page, time: string): Promise<void> {
  now = `2026-12-19T${time}.000Z`;
  await page.clock.setFixedTime(new Date(now));
}

const heard = (delta: string) => say({ type: 'session.input_transcript.delta', delta });
const spoken = (delta: string) => say({ type: 'session.output_transcript.delta', delta });

/** The thinking model of the voice call uses one tool. */
function use(name: string, input: object): void {
  const event = (value: object) =>
    say({ type: 'response.event', delegation_id: 'demo', event: value });
  event({ type: 'response.created', response: { id: 'demo' } });
  event({
    type: 'response.output_item.done',
    response_id: 'demo',
    item: {
      type: 'function_call',
      name,
      call_id: name,
      arguments: JSON.stringify(input),
    },
  });
  event({ type: 'response.completed', response: { id: 'demo' } });
}

/** A quiet synthetic microphone, so the capture needs no device or permission prompt. */
function fakeMicrophone(): void {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    const destination = context.createMediaStreamDestination();
    return Promise.resolve(destination.stream);
  };
}

async function converse(page: Page): Promise<void> {
  await at(page, '10:31:40');
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByText('Listening', { exact: true }).waitFor();
  await at(page, '10:31:52');
  heard('A test in this project fails. Can you ask Codex to run the test suite and fix it?');
  use('agent_submit', { agent: 'codex', prompt: 'Run the test suite', idempotency_key: 'demo' });
  // Wide screens name the Tasks button; phones show a status line that opens the drawer.
  const narrow = page.viewportSize()!.width <= 600;
  await (
    narrow
      ? page.getByRole('button', { name: /codex is working/ })
      : page.getByRole('button', { name: 'Tasks, 1 running' })
  ).waitFor();
  // Wide screens show the tool call in the task side bar as well.
  if (!narrow) await page.getByText('bun test', { exact: true }).waitFor();
  await at(page, '10:32:07');
  spoken('Codex is on it and running the tests now. I will tell you what it finds.');
  await page.getByText('I will tell you what it finds.').waitFor();
  // The call timer reads the server clock on its next refresh.
  await page.waitForFunction(() => {
    const text = document.querySelector('[aria-label="Call duration"]')?.textContent;
    return text !== undefined && text !== null && text !== '0:00';
  });
}

const opening = 'We are happy to announce that version 2.0 is now finally available for everyone.';
const releaseNote = `${opening}

**What is new**

- Search finds notes by meaning, not only by exact words.
- Shared folders show who changed a note last.
- The app starts twice as fast on older phones.

**Before you update**

Export your notes once. The update converts them in place.`;

/** Another agent puts a text on screen during the call, and the caller has it changed by voice. */
async function discussText(page: Page, url: string, home: string): Promise<void> {
  await at(page, '10:31:40');
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByText('Listening', { exact: true }).waitFor();
  const selected = (await (await fetch(new URL('v1/conversations', url))).json()) as {
    selectedId: string;
  };
  await at(page, '10:31:48');
  const response = await fetch(new URL('v1/artifacts', url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${createToken({ home, cwd }, 'docs-agent')}`,
      'Idempotency-Key': 'demo',
    },
    body: JSON.stringify({
      conversation_id: selected.selectedId,
      title: 'Release note 2.0',
      text: releaseNote,
    }),
  });
  if (!response.ok) throw new Error(`No text: ${await response.text()}`);
  const { id } = (await response.json()) as { id: string };
  const text = page.getByRole('region', { name: 'Release note 2.0' });
  await text.waitFor();
  spoken('Your docs agent sent the release note. It is on your screen.');
  await page.getByText('It is on your screen.').waitFor();
  await at(page, '10:32:03');
  heard('The first sentence is too long. Just say that version 2.0 is here.');
  use('artifact', {
    action: 'edit',
    id,
    title: null,
    text: null,
    edits: [{ old: opening, new: 'Version 2.0 is here.' }],
    revision: 1,
    result_id: null,
    offset: null,
  });
  await text.getByText('Version 2.0 is here.').waitFor();
  await at(page, '10:32:09');
  spoken('Done. Shall I send it back to the docs agent?');
  await page.getByText('Shall I send it back').waitFor();
}

const desktop: BrowserContextOptions = {
  viewport: { width: 960, height: 600 },
  deviceScaleFactor: 2,
};
const phone: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
// The README shows the dark app to every visitor, whatever their GitHub theme is.
const asset = (name: string) => join(import.meta.dir, `../../assets/ovh-${name}-dark.png`);

/** Rounds the corners and adds a thin bezel, so a phone picture reads as a phone in a README. */
async function frame(browser: Browser, picture: Buffer, path: string) {
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await localMediaPeer(page);
  await page.setContent(
    `<body style="margin:0"><div style="display:inline-block;line-height:0;overflow:hidden;` +
      `border:6px solid #3a4047;border-radius:48px">` +
      `<img width="390" src="data:image/png;base64,${picture.toString('base64')}"></div>`,
  );
  await page.locator('div').screenshot({ path, omitBackground: true });
  await page.close();
}

async function shoot(browser: Browser, page: Page, name: string, framed: boolean) {
  const picture = await page.screenshot({ animations: 'disabled' });
  if (framed) await frame(browser, picture, asset(name));
  else await Bun.write(asset(name), picture);
}

/** Each device gets its own server and conversation, so all pictures show the same call. */
async function capture(
  browser: Browser,
  name: 'app' | 'text' | 'phone',
  device: BrowserContextOptions,
) {
  const home = join(root, name);
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { cwd, home, port: 0 },
    {
      liveSockets,
      agents: { processes },
      liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
    },
  );
  const page = await browser.newPage({
    ...device,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  });
  await localMediaPeer(page);
  try {
    page.setDefaultTimeout(30_000);
    // The conversation list stays closed, so the call and its task get the room.
    await page.addInitScript(() => {
      localStorage.setItem('ovh.conversations', 'false');
      localStorage.setItem('ovh.tasks', 'true');
    });
    await page.addInitScript(fakeMicrophone);
    await page.goto(runtime.url);
    if (name === 'text') {
      await discussText(page, runtime.url.toString(), home);
      return await shoot(browser, page, 'text', false);
    }
    await converse(page);
    if (name === 'app') await shoot(browser, page, 'app', false);
    else {
      await shoot(browser, page, 'phone-call', true);
      // Phones keep the tasks in a drawer behind this button.
      await page.getByRole('button', { name: /codex is working/ }).click();
      await page.getByText('bun test', { exact: true }).waitFor();
      await shoot(browser, page, 'phone-tasks', true);
    }
  } finally {
    await page.close();
    runtime.close();
  }
}

const browser = await chromium.launch();
try {
  await capture(browser, 'app', desktop);
  await capture(browser, 'text', { ...desktop, viewport: { width: 1200, height: 700 } });
  await capture(browser, 'phone', phone);
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}

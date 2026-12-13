/**
 * Renders the README screenshots of the built web app: a synthetic voice provider and a scripted
 * coding agent, so no credentials, paid calls or personal data are involved.
 * Run with `bun run generate:screenshot`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentChannelEvents, LiveSocketEvents, LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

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
transport = "websocket"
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

const heard = (delta: string) => say({ type: 'session.input_transcript.delta', delta });
const spoken = (delta: string) => say({ type: 'session.output_transcript.delta', delta });

function delegate(prompt: string): void {
  const event = (value: object) =>
    say({ type: 'response.event', delegation_id: 'demo', event: value });
  event({ type: 'response.created', response: { id: 'demo' } });
  event({
    type: 'response.output_item.done',
    response_id: 'demo',
    item: {
      type: 'function_call',
      name: 'agent_submit',
      call_id: 'submit',
      arguments: JSON.stringify({ agent: 'codex', prompt, idempotency_key: 'demo' }),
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
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByText('Listening', { exact: true }).waitFor();
  heard('A test in this project fails. Can you ask Codex to run the test suite and fix it?');
  delegate('Run the test suite');
  await page.getByRole('button', { name: 'Tasks, 1 running' }).waitFor();
  // Wide screens show the tool call in the task side bar as well.
  if (page.viewportSize()!.width > 600) await page.getByText('bun test', { exact: true }).waitFor();
  spoken('Codex is on it and running the tests now. I will tell you what it finds.');
  heard('Great. While it works, what should I check first?');
  spoken('Look at your latest change. A new failure usually starts there.');
  await page.getByText('A new failure usually starts there.', { exact: false }).waitFor();
}

const devices: Record<string, BrowserContextOptions> = {
  app: { viewport: { width: 1200, height: 720 } },
  'app-phone': { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

/** Each device gets its own server and conversation, so both pictures show the same call. */
async function capture(browser: Browser, name: string, device: BrowserContextOptions) {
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
    deviceScaleFactor: 2,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  try {
    page.setDefaultTimeout(10_000);
    // The task panel is a side bar on wide screens. Phones keep it behind the Tasks button.
    await page.addInitScript(() => localStorage.setItem('ovh.tasks', 'true'));
    await page.addInitScript(fakeMicrophone);
    await page.goto(runtime.url);
    await converse(page);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: join(import.meta.dir, `../../assets/ovh-${name}-${colorScheme}.png`),
        animations: 'disabled',
      });
    }
  } finally {
    await page.close();
    runtime.close();
  }
}

const browser = await chromium.launch();
try {
  for (const [name, device] of Object.entries(devices)) await capture(browser, name, device);
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}

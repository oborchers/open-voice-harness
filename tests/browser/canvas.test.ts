import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import type { Locator, Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';
import { browserVoice } from '../live/browser-voice';
import {
  answersRead,
  askMany,
  askQuestions,
  askSized,
  askUrgent,
  finishBriefing,
  putBriefing,
  sized,
} from './canvas-fixture';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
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

/** A microphone without hardware. */
function simulatedAudio() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

/** The answers of the browser can be made to get lost on their way. */
async function connection(page: Page) {
  const network = { lost: false };
  await page.route(/\/v1\/decisions\/[^/]+\/answer$/, (route) =>
    network.lost ? route.abort() : route.continue(),
  );
  return network;
}

const rect = async (locator: Locator) => (await locator.boundingBox())!;
const question = (page: Page) => page.getByRole('region', { name: 'Question' });
const heading = (page: Page, name: string) => page.getByRole('heading', { name });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const counter = (page: Page) => page.getByRole('button', { name: / left/ });
const option = (page: Page, name: RegExp) => question(page).getByRole('button', { name }).first();
const line = (page: Page, name: RegExp) =>
  page.getByRole('navigation', { name: 'Overview' }).getByRole('button', { name });

interface Opening {
  width: number;
  height: number;
  scheme?: 'light' | 'dark';
  first?: string;
}

type Runtime = ReturnType<typeof startTestRuntime>;

/** The decisions of the folder as the voice of a call reaches them. */
async function voice(runtime: Runtime) {
  let answers = 0;
  const response = await fetch(new URL('/v1/session', runtime.url));
  const { session } = (await response.json()) as { session: { folder: string } };
  const { desk } = runtime.store.workspace;
  return {
    list: (name?: string) =>
      desk.list(session.folder, name) as { first: { id: string; number: number } },
    onScreen: (id: string) => desk.onScreen(session.folder, id),
    /** An answer of the voice without any call before it, as from the state it holds. */
    answer: (id: string, option: string) =>
      desk.answer(session.folder, id, {
        option_ids: [option],
        request_id: `voice-${++answers}`,
      }) as { sent?: object; unshown?: object; not_sent?: string },
    entry: (id: string) => runtime.store.workspace.decisions.get(session.folder, id).answer,
  };
}

async function withCanvas(
  run: (url: string, open: typeof openPage, runtime: Runtime) => Promise<void>,
  ask: (url: string) => Promise<void> = askQuestions,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-canvas-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  try {
    const response = await fetch(new URL('/v1/settings/canvas', runtime.url), {
      method: 'PUT',
      headers: { origin: new URL(runtime.url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.status).toBe(200);
    await ask(runtime.url);
    await run(runtime.url, openPage, runtime);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

async function openPage(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  { width, height, scheme = 'light', first = 'Which floor tiles do we order?' }: Opening,
) {
  const page = await browser.newPage({
    baseURL: url,
    viewport: { width, height },
    hasTouch: width < 700,
    colorScheme: scheme,
  });
  page.setDefaultTimeout(7500);
  await localMediaPeer(page);
  await page.addInitScript(simulatedAudio);
  const network = await connection(page);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  await heading(page, first).waitFor();
  return { page, network };
}

const shot = async (page: Page, name: string) => {
  if (screenshots) await page.screenshot({ path: join(screenshots, `canvas-${name}.png`) });
};

const phoneSize = { width: 390, height: 844 };

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !done(); tries++) await Bun.sleep(50);
  expect(done()).toBe(true);
}

test('on a phone the cards are answered with one thumb, also over a lost connection', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page, network } = await open(browser, url, phoneSize);
      expect(await page.getByRole('navigation', { name: 'Overview' }).count()).toBe(0);
      for (const name of [/^A Grey/, /^B White/]) {
        const box = await rect(option(page, name));
        expect(box.height).toBeGreaterThanOrEqual(56);
        expect(box.y).toBeGreaterThan(phoneSize.height / 3);
      }
      await shot(page, '390-choice');

      network.lost = true;
      await option(page, /^A Grey/).click();
      await page.getByText('Not received yet').waitFor();
      await shot(page, '390-not-received');
      network.lost = false;
      await key(page, 'Try again').click();

      await heading(page, 'Send the invitation to the team?').waitFor();
      await page.getByText('Once your answer reaches the agent, there is no way back.').waitFor();
      await shot(page, '390-approval');
      await option(page, /^A Send it/).click();
      await heading(page, 'Which headline goes on the start page?').waitFor();
      await page.getByRole('region', { name: 'Two headlines' }).waitFor();
      await shot(page, '390-series');

      // Nobody has read the approval yet, so it can be taken back.
      await key(page, 'Undo').click();
      await heading(page, 'Send the invitation to the team?').waitFor();
      await option(page, /^A Send it/)
        .and(page.locator(':enabled'))
        .waitFor();

      // The head has a menu on a long press.
      await heading(page, 'Send the invitation to the team?').dispatchEvent('pointerdown', {
        pointerType: 'touch',
        button: 0,
        bubbles: true,
      });
      await page.getByRole('menuitem', { name: 'Show all questions' }).click();
      await page.getByRole('navigation', { name: 'Questions' }).waitFor();
      await shot(page, '390-list');

      // The browser's Back closes the list and nothing else.
      await page.goBack();
      await heading(page, 'Send the invitation to the team?').waitFor();
      // What was taken back unread never reaches the sender: only the tiles were answered.
      expect((await answersRead(url)).map(({ kind }) => kind)).toEqual(['answer']);
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('a sender puts a briefing down, it is a card after the decisions, and "Seen" ends it', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const issue = await putBriefing(url);
      const { page } = await open(browser, url, phoneSize);
      await counter(page).getByText('5 left').waitFor();
      const read = async () => {
        await counter(page).click();
        await page.getByRole('navigation', { name: 'To read' }).getByRole('button').click();
      };
      await read();
      const sheet = page.getByRole('region', { name: 'Sheet' });
      await sheet.getByRole('button', { name: /Which floor tiles/ }).waitFor();
      await shot(page, '390-sheet');
      await finishBriefing(url, issue);
      await sheet.waitFor({ state: 'detached' });
      await heading(page, 'Which floor tiles do we order?').waitFor();

      await putBriefing(url, '2027-01-03');
      await counter(page).getByText('5 left').waitFor();
      await read();
      await key(page, 'Seen').click();
      await sheet.waitFor({ state: 'detached' });
      await counter(page).getByText('4 left').waitFor();
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('the call and a begun message survive the change of view, with one call bar', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, phoneSize);
      await key(page, 'Start call').click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
        ),
      );
      expect(new URL(page.url()).pathname).toBe('/canvas');
      const bar = page.getByRole('region', { name: 'Current call' });
      expect(await bar.count()).toBe(1);
      for (const name of ['Mute microphone', 'Write a message', 'End call'])
        expect((await rect(bar.getByRole('button', { name, exact: true }))).height).toBeGreaterThan(
          43,
        );
      const card = await rect(question(page));
      expect(card.y + card.height).toBeLessThanOrEqual((await rect(bar)).y + 1);
      await shot(page, '390-call');

      await key(page, 'Write a message').click();
      const field = page.getByRole('textbox', { name: 'Message' });
      await field.fill('Half a thought');
      await shot(page, '390-call-text');
      await field.press('Escape');
      expect(await field.count()).toBe(0);

      await key(page, 'Conversations').click();
      await page.waitForURL((address) => address.pathname !== '/canvas');
      expect(await bar.count()).toBe(1);
      expect(await field.inputValue()).toBe('Half a thought');
      await key(page, 'Show conversations').click();
      await page.getByRole('button', { name: 'Canvas', exact: true }).click();
      await page.waitForURL('**/canvas');
      await key(page, 'Write a message').click();
      expect(await field.inputValue()).toBe('Half a thought');
      expect(await field.count()).toBe(1);
      await bar.getByRole('button', { name: 'End call', exact: true }).click();
      await key(page, 'Start call').waitFor();
    } finally {
      await browser.close();
    }
  });
}, 60_000);

/** The sound that the microphone track of the call's peer has carried. */
const spokenEnergy = (page: Page) =>
  page.evaluate(async () => {
    let energy = 0;
    for (const peer of (window as unknown as { peers: RTCPeerConnection[] }).peers)
      (await peer.getStats()).forEach(
        (row: { type: string; kind?: string; totalAudioEnergy?: number }) => {
          if (row.type === 'media-source' && row.kind === 'audio')
            energy += row.totalAudioEnergy ?? 0;
        },
      );
    return energy;
  });
/** A second of tone at the microphone's rate. */
const tone = Int16Array.from({ length: 24000 }, (_, i) => Math.round(Math.sin(i / 8) * 8000));

test('the paid probe starts its call from the card, which is heard there and hangs up', async () => {
  await withCanvas(async (url) => {
    // The caller of the probe, against the server with the preview on.
    const voice = await browserVoice(new Int16Array(), url, (page) => localMediaPeer(page));
    try {
      const { page } = voice;
      expect(new URL(page.url()).pathname).toBe('/canvas');
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
        ),
      );
      const before = await spokenEnergy(page);
      await voice.speak(tone);
      expect(await spokenEnergy(page)).toBeGreaterThan(before + 0.001);
      await voice.end();
      await key(page, 'Start call').waitFor();
    } finally {
      await voice.close();
    }
  });
}, 60_000);

test('from a conversation the screen comes to the card with the answer of the call', async () => {
  await withCanvas(async (url, open, runtime) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, { width: 1440, height: 900 });
      await key(page, 'Start call').click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
        ),
      );
      const call = await voice(runtime);
      const listed = await fetch(new URL('/v1/decisions', url), {
        headers: { origin: new URL(url).origin },
      });
      const { decisions } = (await listed.json()) as {
        decisions: { id: string; content: { key: string } }[];
      };
      const tiles = decisions.find(({ content }) => content.key === 'tiles')!;
      // The card that lies there counts as shown.
      await until(() => call.onScreen(tiles.id));
      await key(page, 'Conversations').click();
      await page.waitForURL((address) => address.pathname !== '/canvas');
      await until(() => !call.onScreen(tiles.id));
      // Named from the state, answered from the conversation: the next card follows.
      expect(call.answer(tiles.id, 'A')).toHaveProperty('unshown');
      await page.waitForURL('**/canvas');
      await heading(page, 'Send the invitation to the team?').waitFor();
      await key(page, 'End call').click();
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('what the call talks about comes as the card, and an approval on it counts as shown', async () => {
  await withCanvas(async (url, open, runtime) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, { width: 1440, height: 900 });
      await key(page, 'Start call').click();
      // The voice speaks only once the call is ready.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
        ),
      );
      await key(page, 'Conversations').click();
      await page.waitForURL((address) => address.pathname !== '/canvas');
      const call = await voice(runtime);
      // The approval is the one question of the office, which the voice asks to stay with.
      const asked = performance.now();
      const { first } = call.list();
      await page.waitForURL('**/canvas');
      await heading(page, 'Which floor tiles do we order?').waitFor();
      console.info(`card on screen after ${Math.round(performance.now() - asked)} ms`);
      await question(page).getByText(`No. ${first.number}`).waitFor();
      await shot(page, '1440-call-card');

      call.list('Private');
      await line(page, /^Private/)
        .and(page.locator('[aria-pressed="true"]'))
        .waitFor();
      await key(page, 'End call').click();
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('a visible approval is reported to the server until its card leaves', async () => {
  await withCanvas(async (url, open, runtime) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, { width: 1440, height: 900 });
      const call = await voice(runtime);
      const listed = await fetch(new URL('/v1/decisions', url), {
        headers: { origin: new URL(url).origin },
      });
      const { decisions } = (await listed.json()) as {
        decisions: { id: string; content: { key: string } }[];
      };
      const invitation = decisions.find(({ content }) => content.key === 'invitation')!;
      expect(call.onScreen(invitation.id)).toBe(false);
      await key(page, 'Next').click();
      await heading(page, 'Send the invitation to the team?').waitFor();
      await until(() => call.onScreen(invitation.id));
      await key(page, 'Conversations').click();
      await until(() => !call.onScreen(invitation.id));
      await page.getByRole('button', { name: 'Canvas', exact: true }).click();
      await key(page, 'Next').click();
      await heading(page, 'Send the invitation to the team?').waitFor();
      await until(() => call.onScreen(invitation.id));
      // A yes to the card on screen counts, also without any call of the voice before it.
      expect(call.answer(invitation.id, 'A')).not.toHaveProperty('not_sent');
      expect(call.entry(invitation.id)).toMatchObject({ shown_by: 'screen' });
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('on a desktop the card stands beside the overview, its basis beside the answers', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const sizes: number[] = [];
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 2560, height: 1067 },
      ])
        for (const scheme of ['light', 'dark'] as const) {
          const { page } = await open(browser, url, { ...viewport, scheme });
          const name = `${viewport.width}-${scheme}`;
          const overview = await rect(page.getByRole('navigation', { name: 'Overview' }));
          const card = await rect(question(page));
          expect(card.x).toBeGreaterThanOrEqual(overview.x + overview.width);
          expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
          await shot(page, `${name}-choice`);
          await heading(page, 'Which floor tiles do we order?').click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Show all questions' }).waitFor();
          await shot(page, `${name}-menu`);
          await page.keyboard.press('Escape');

          await key(page, 'Next').click();
          const basis = page.getByRole('region', { name: 'What you approve' });
          await basis.waitFor();
          const approve = option(page, /^A Send it/);
          await approve.click({ trial: true });
          const answers = await rect(approve);
          expect((await rect(basis)).x).toBeGreaterThan(answers.x + answers.width);
          const title = heading(page, 'Send the invitation to the team?');
          sizes.push(await title.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)));
          await shot(page, `${name}-approval`);
          await page.close();
        }
      // The large screen writes larger.
      expect(sizes[2]!).toBeGreaterThan(sizes[0]!);
    } finally {
      await browser.close();
    }
  });
}, 90_000);

test('forty questions with a very long text stay calm, and a part is walked through alone', async () => {
  await withCanvas(
    async (url, open) => {
      const browser = await chromium.launch();
      try {
        const first = 'Invented question number 1?';
        const pages = [];
        for (const viewport of [
          phoneSize,
          { width: 1440, height: 900 },
          { width: 2560, height: 1067 },
        ]) {
          const { page } = await open(browser, url, { ...viewport, first });
          await counter(page).getByText('40 left').waitFor();
          const answer = await rect(option(page, /^A Yes/));
          expect(answer.y + answer.height).toBeLessThanOrEqual(viewport.height);
          await shot(page, `${viewport.width}-forty`);
          pages.push(page);
        }
        const [phone, desktop] = pages as [Page, Page];

        // What arrives while a card is read changes only the numbers.
        const before = await rect(heading(desktop, first));
        await askUrgent(url);
        await counter(desktop).getByText('41 left').waitFor();
        expect(await rect(heading(desktop, first))).toEqual(before);
        await counter(phone).getByText('41 left').waitFor();

        await line(desktop, /^Private/).click();
        await counter(desktop).getByText('20 left in Private').waitFor();
        await shot(desktop, '1440-private');
        await counter(desktop).click();
        await desktop.getByRole('navigation', { name: 'Questions' }).waitFor();
        await shot(desktop, '1440-forty-list');
        await counter(desktop).click();

        // The part is walked through alone, and what lies outside it stays open.
        for (let left = 19; left >= 0; left--) {
          await option(desktop, /^A Yes/).click();
          await counter(desktop).getByText(`${left} left in Private`).waitFor();
        }
        await desktop.getByText('Private is done.').waitFor();
        await shot(desktop, '1440-private-done');
        await key(desktop, 'Continue with everything else, 21 left').click();
        await counter(desktop).getByText('21 left').waitFor();
      } finally {
        await browser.close();
      }
    },
    (url) => askMany(url),
  );
}, 90_000);

test('a longer question is set smaller and 330 characters take four lines at most', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, { width: 2560, height: 1067, first: sized[0]! });
      const set: { size: number; lines: number }[] = [];
      for (const question of sized) {
        const title = heading(page, question);
        await title.waitFor();
        set.push(
          await title.evaluate((node) => {
            const style = getComputedStyle(node);
            const height = node.getBoundingClientRect().height;
            return {
              size: parseFloat(style.fontSize),
              lines: Math.round(height / parseFloat(style.lineHeight)),
            };
          }),
        );
        if (question !== sized.at(-1)) await key(page, 'Next').click();
        else await shot(page, '2560-longest');
      }
      expect(set[0]!.size).toBeGreaterThan(set[1]!.size);
      expect(set[1]!.size).toBeGreaterThan(set[2]!.size);
      expect(set[2]!.lines).toBeLessThanOrEqual(4);
    } finally {
      await browser.close();
    }
  }, askSized);
}, 60_000);

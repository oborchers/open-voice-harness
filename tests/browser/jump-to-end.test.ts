import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';
import { responsesPeer } from '../integration/responses-peer';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile]
prompt = "Jump to end fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "webrtc"
responsesModel = "gpt-6-luna"
[profile.summary]
adapter = "none"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const traceDirectory = process.env['OVH_SCROLL_TRACE_DIR'];
const touchCpuRates = (process.env['OVH_TOUCH_CPU_RATES'] ?? '6').split(',').map(Number);
const layouts = [
  { name: '390x844', width: 390, height: 844 },
  { name: '390x420-keyboard', width: 390, height: 420 },
  { name: '1440x900', width: 1440, height: 900 },
];

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    return Promise.resolve(context.createMediaStreamDestination().stream);
  };
}

function recordScrollState() {
  const samples: Record<string, unknown>[] = [];
  let last: Record<string, unknown> = { followBottom: true, readerLeft: false };
  (window as Window & { scrollTrace?: Record<string, unknown>[] }).scrollTrace = samples;
  window.addEventListener('aui-scroll-state', (event) => {
    last = (event as CustomEvent<Record<string, unknown>>).detail;
    samples.push(last);
  });
  const frame = () => {
    const area = document.querySelector<HTMLElement>('.fade-top');
    if (area) {
      if (!area.hasAttribute('data-aui-scroll-trace'))
        area.setAttribute('data-aui-scroll-trace', '');
      samples.push({
        ...last,
        trigger: 'animation-frame',
        time: performance.now(),
        scrollTop: area.scrollTop,
        scrollHeight: area.scrollHeight,
        clientHeight: area.clientHeight,
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

async function scrollTrace(browser: Browser) {
  const page = browser.contexts()[0]?.pages()[0];
  return page
    ? page.evaluate(
        () => (window as Window & { scrollTrace?: Record<string, unknown>[] }).scrollTrace ?? [],
      )
    : [];
}

async function dumpScrollTrace(browser: Browser) {
  const samples = await scrollTrace(browser);
  for (let offset = 0; offset < samples.length; offset += 100)
    console.error(`scroll-trace ${offset}: ${JSON.stringify(samples.slice(offset, offset + 100))}`);
}

async function saveScrollTrace(browser: Browser, label: string) {
  if (!traceDirectory) return;
  mkdirSync(traceDirectory, { recursive: true });
  writeFileSync(
    join(traceDirectory, `${label}-${Date.now()}.json`),
    JSON.stringify(await scrollTrace(browser)),
  );
}

async function fullEntry(page: Page, index: number) {
  await page
    .getByText(`Entry ${index}. ${'A line that fills the transcript. '.repeat(3)}`, {
      exact: false,
    })
    .waitFor();
}

const streamText = (index: number) => `Stream ${index}. Growing speech. `;
const viewport = (page: Page) => page.locator('.fade-top');
const scrollTop = (page: Page) => viewport(page).evaluate((element) => element.scrollTop);
const jump = (page: Page) => page.getByRole('button', { name: 'Jump to latest', exact: true });

async function shot(page: Page, name: string) {
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, name) });
  }
}

/** Force the resize notification to run before the queued native scroll event. */
async function growWhileReading(page: Page, source: 'resize' | 'mutation') {
  await viewport(page).evaluate(
    (element, source) =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => {
          element.scrollTop = 0;
          // Deliver a resize before the browser's next scroll event. This used to
          // restore the end from stale follow state and hide the jump button.
          if (source === 'resize') element.style.paddingBottom = '1px';
          else
            element.querySelector('[role=log]')!.append(document.createTextNode('Late content.'));
          requestAnimationFrame(() => done());
        });
      }),
    source,
  );
}

async function atBottom(page: Page) {
  await page.waitForFunction(() => {
    const area = document.querySelector('.fade-top')!;
    return (
      area.scrollHeight > area.clientHeight &&
      area.scrollHeight - area.scrollTop - area.clientHeight <= 1
    );
  });
}

/** A browser clamp after shrinking content must preserve following later growth. */
async function clampAtEnd(page: Page, say: (index: number) => void) {
  await viewport(page).evaluate((element) => {
    element.style.paddingBottom = '120px';
  });
  await atBottom(page);
  const before = await scrollTop(page);
  await viewport(page).evaluate((element) => {
    element.style.paddingBottom = '0px';
  });
  await atBottom(page);
  expect(await scrollTop(page)).toBeLessThan(before);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: size.height + 60 });
  await atBottom(page);
  await page.setViewportSize(size);
  await atBottom(page);
  say(31);
  await page.getByText('Entry 31.').waitFor({ state: 'attached' });
  await atBottom(page);
  expect(await jump(page).count()).toBe(0);
}

async function touch(
  page: Page,
  gesture: 'tap' | 'down' | 'up' | 'end' | 'cancel' | 'jitter',
  distance = 5,
  reachTop = false,
) {
  await viewport(page).evaluate(
    (element, { gesture, distance, reachTop }) => {
      const dispatch = (type: string, y: number) => {
        const point = new Touch({ identifier: 1, target: element, clientY: y });
        element.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            touches: type === 'touchend' || type === 'touchcancel' ? [] : [point],
          }),
        );
      };
      if (gesture === 'end' || gesture === 'cancel') dispatch(`touch${gesture}`, 200 + distance);
      else {
        dispatch('touchstart', 200);
        if (reachTop) element.scrollTop = 0;
        if (gesture === 'jitter')
          for (const offset of [distance, 0, distance, 0, distance])
            dispatch('touchmove', 200 + offset);
        else if (gesture !== 'tap')
          dispatch('touchmove', gesture === 'up' ? 200 + distance : 200 - distance);
        if (gesture !== 'up') dispatch('touchend', 200 - distance);
      }
    },
    { gesture, distance, reachTop },
  );
}

async function shortHistory(page: Page, say: (index: number) => void, cpuRate: number) {
  say(-6);
  await fullEntry(page, -6);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  try {
    expect(await scrollTop(page)).toBe(0);
    expect(
      await viewport(page).evaluate((element) => element.scrollHeight <= element.clientHeight),
    ).toBe(true);
    await touch(page, 'up', 60);
    await touch(page, 'end');
    expect(await jump(page).count()).toBe(0);
    for (let index = -5; index <= -1; index++) say(index);
    await fullEntry(page, -1);
    await atBottom(page);
    expect(await jump(page).count()).toBe(0);
  } finally {
    await session.detach();
  }
}

/** Finger jitter stays pinned; crossing the drag threshold leaves the end. */
async function touchFollowing(page: Page, say: (index: number) => void) {
  let next = 32;
  for (const gesture of ['tap', 'down', 'cancel'] as const) {
    await fullEntry(page, next - 1);
    await touch(page, gesture === 'cancel' ? 'up' : gesture);
    if (gesture === 'cancel') await touch(page, 'cancel');
    say(next);
    await fullEntry(page, next++);
    await atBottom(page);
    expect(await jump(page).count()).toBe(0);
  }
  await touch(page, 'jitter', 5);
  say(35);
  await fullEntry(page, 35);
  await atBottom(page);
  expect(await jump(page).count()).toBe(0);
  await touch(page, 'end');

  await touch(page, 'up', 60, true);
  const reading = await scrollTop(page);
  say(36);
  await fullEntry(page, 36);
  await touch(page, 'end');
  await jump(page).waitFor();
  say(37);
  await fullEntry(page, 37);
  expect(await scrollTop(page)).toBe(reading);
  await jump(page).click();
  await atBottom(page);
}

async function detachedTouch(page: Page, end: 'touchend' | 'touchcancel') {
  await viewport(page).evaluate(
    (element, end) =>
      new Promise<void>((done) => {
        const target = document.createElement('span');
        element.append(target);
        const dispatch = (type: string, y: number) => {
          target.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              touches: type === end ? [] : [new Touch({ identifier: 1, target, clientY: y })],
            }),
          );
        };
        dispatch('touchstart', 200);
        dispatch('touchmove', 260);
        target.remove();
        dispatch(end, 201);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      }),
    end,
  );
}

/** A growing message can remove the original touch target before release. */
async function touchRelease(page: Page, say: (index: number) => void) {
  await fullEntry(page, 37);
  let next = 40;
  for (const end of ['touchend', 'touchcancel'] as const) {
    await detachedTouch(page, end);
    say(next);
    await fullEntry(page, next++);
    await jump(page).waitFor();
    await jump(page).evaluate((element) => (element as HTMLButtonElement).click());
    await atBottom(page);
  }
}

async function explicitTouchJump(page: Page, say: (index: number) => void) {
  let next = 44;
  for (const action of ['jump', 'send'] as const) {
    if (action === 'send')
      await page.getByRole('textbox', { name: 'Message' }).fill('Follow my sent message');
    await touch(page, 'up', 60);
    say(next);
    await page.getByText(`Entry ${next++}.`).waitFor({ state: 'attached' });
    await jump(page).waitFor();
    const button =
      action === 'jump' ? jump(page) : page.getByRole('button', { name: 'Send', exact: true });
    await button.evaluate((element) => (element as HTMLButtonElement).click());
    if (action === 'send')
      await page.getByRole('log').getByText('Follow my sent message').waitFor();
    await atBottom(page);
    await touch(page, 'end');
    say(next);
    await page.getByText(`Entry ${next++}.`).waitFor({ state: 'attached' });
    await atBottom(page);
  }
}

async function dispatchTouch(
  page: Page,
  session: CDPSession,
  area: { x: number; y: number; width: number; height: number },
) {
  const offset = await page.evaluate(
    () => (window as Window & { scrollTrace?: Record<string, unknown>[] }).scrollTrace?.length ?? 0,
  );
  const x = area.x + area.width / 2;
  const y = area.y + area.height / 4;
  const step = Math.min(30, (area.height * 0.75 - 16) / 16);
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y, id: 1 }],
  });
  try {
    for (let index = 1; index <= 16; index++)
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y + index * step, id: 1 }],
      });
    await viewport(page).evaluate((element) => {
      element.dataset['scrollEnded'] = 'false';
      element.addEventListener(
        'scrollend',
        () => {
          element.dataset['scrollEnded'] = 'true';
        },
        { once: true },
      );
    });
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const moved = await page.evaluate(
    (offset) =>
      (window as Window & { scrollTrace?: Record<string, unknown>[] }).scrollTrace
        ?.slice(offset)
        .some((sample) => sample['trigger'] === 'touchmove') ?? false,
    offset,
  );
  if (!moved)
    throw new Error(
      'Touch input failure: Input.dispatchTouchEvent delivered no touchmove to the transcript viewport.',
    );
  try {
    await page.waitForFunction((offset) => {
      const samples =
        (window as Window & { scrollTrace?: Record<string, unknown>[] }).scrollTrace?.slice(
          offset,
        ) ?? [];
      let previous: { top: number; height: number } | undefined;
      for (const sample of samples) {
        const top = sample['scrollTop'],
          height = sample['scrollHeight'];
        if (typeof top !== 'number' || typeof height !== 'number') continue;
        if (previous && top < previous.top && height >= previous.height) return true;
        previous = { top, height };
      }
      return false;
    }, offset);
  } catch {
    throw new Error(
      'Touch moves reached the transcript viewport, but scrollTop never decreased. Inspect scroll-trace for a controller or default-scroll interruption.',
    );
  }
}

/** Native gestures run while live transcript entries keep changing the content height. */
async function nativeGrowth(
  page: Page,
  grow: (index: number) => void,
  input: 'mouse' | 'touch' | 'keyboard',
  cpuRate: number,
) {
  const session = await page.context().newCDPSession(page);
  if (input === 'touch') await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  const area = (await viewport(page).boundingBox())!;
  await viewport(page).evaluate((element, input) => {
    element.dataset['scrollEnded'] = 'false';
    if (input === 'touch') return;
    element.addEventListener(
      'scrollend',
      () => {
        element.dataset['scrollEnded'] = 'true';
      },
      { once: true },
    );
  }, input);
  let next = 1;
  let until = Number.POSITIVE_INFINITY;
  const sustained = Promise.withResolvers<void>();
  const timer = setInterval(() => {
    grow(next++);
    if (next >= until) {
      clearInterval(timer);
      sustained.resolve();
    }
  }, 100);
  try {
    if (input === 'keyboard') {
      await page.getByRole('log').evaluate((element) => {
        (element as HTMLElement).focus({ preventScroll: true });
      });
      await page.keyboard.press('Home');
      await page.waitForFunction(() => document.querySelector('.fade-top')!.scrollTop <= 1);
    } else if (input === 'touch') {
      if ((await scrollTop(page)) <= 0)
        throw new Error('Touch fixture has no earlier history to scroll into.');
      await dispatchTouch(page, session, area);
    } else {
      await session.send('Input.synthesizeScrollGesture', {
        x: area.x + area.width / 2,
        y: area.y + area.height / 2,
        yDistance: 500,
        speed: 500,
        gestureSourceType: input,
        preventFling: true,
      });
    }
    await page.waitForFunction(
      () => (document.querySelector('.fade-top') as HTMLElement).dataset['scrollEnded'] === 'true',
    );
    await jump(page).waitFor();
    const reading = await scrollTop(page);
    const height = await viewport(page).evaluate((element) => element.scrollHeight);
    until = next + 20;
    await sustained.promise;
    await page.waitForFunction(
      (height) => document.querySelector('.fade-top')!.scrollHeight > height + 100,
      height,
    );
    expect(await scrollTop(page)).toBe(reading);
    expect(await viewport(page).evaluate((element) => element.scrollHeight)).toBeGreaterThan(
      height + 100,
    );
  } finally {
    clearInterval(timer);
    await session.detach();
  }
  expect(next).toBeGreaterThan(1);
  expect(await jump(page).count()).toBe(1);
  // Control the user's downward input and its resulting scroll in one task.
  // Word revelation may still grow the transcript between rendering frames.
  await viewport(page).evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: 1000, bubbles: true }));
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event('scroll'));
  });
  await jump(page).waitFor({ state: 'detached' });
  const height = await viewport(page).evaluate((element) => element.scrollHeight);
  for (let index = 0; index < 5; index++) grow(next + index);
  await page.waitForFunction(
    (height) => document.querySelector('.fade-top')!.scrollHeight > height + 26,
    height,
  );
  await atBottom(page);
  expect(await jump(page).count()).toBe(0);
}

async function check(
  scheme: 'light' | 'dark',
  layout: (typeof layouts)[number],
  input?: 'mouse' | 'touch' | 'keyboard',
  source: 'resize' | 'mutation' | 'short' = 'resize',
  cpuRate = 6,
) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-jump-'));
  writeFileSync(join(home, 'config.toml'), config);
  const live = provider();
  const text = responsesPeer();
  text.release();
  const runtime = startTestRuntime({ home, cwd: home, port: 0 }, { liveSockets: live.factory });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: layout.width, height: 844 },
      colorScheme: scheme,
      hasTouch: input === 'touch',
    });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.addInitScript(simulatedMicrophone);
    await page.addInitScript(recordScrollState);
    await page.goto(runtime.url);
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await page.getByText('Listening', { exact: true }).waitFor();
    const sessionId = runtime.store.events(0)[0]!.sessionId;
    const say = (index: number) =>
      runtime.store.transcript(sessionId, {
        role: index % 2 ? 'assistant' : 'user',
        origin: 'voice',
        hearing: index % 2 ? 'played' : 'received',
        ...(index % 2 ? { responseId: `r-${index}` } : {}),
        text: `Entry ${index}. ${'A line that fills the transcript. '.repeat(3)}`,
      });
    if (source === 'short') {
      await shortHistory(page, say, cpuRate);
      return;
    }
    for (let index = 0; index < 30; index++) say(index);
    await page.getByText('Entry 29.').waitFor();
    await page.setViewportSize({ width: layout.width, height: layout.height });

    // At the end, the button is gone.
    expect(await jump(page).count()).toBe(0);

    // Reading above shows it, and a new entry does not move the reader.
    await growWhileReading(page, source);
    await jump(page).waitFor();
    const reading = await scrollTop(page);
    say(30);
    await page.getByText('Entry 30.').waitFor({ state: 'attached' });
    await page.waitForFunction(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(reading);
    await shot(page, `jump-${layout.name}-${scheme}.png`);

    // It covers neither the field nor the call bar.
    const button = (await jump(page).boundingBox())!;
    const field = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(field.y);
    expect(button.width).toBeGreaterThanOrEqual(44);
    const dock = await page
      .getByRole('button', { name: /hang up|end call/i })
      .first()
      .boundingBox();
    if (dock) expect(button.y + button.height).toBeLessThanOrEqual(dock.y);

    // One tap reaches the newest entry and the button leaves.
    await jump(page).click();
    await jump(page).waitFor({ state: 'detached' });
    await page.waitForFunction(() => {
      const area = document.querySelector('.fade-top')!;
      return area.scrollHeight - area.scrollTop - area.clientHeight <= 1;
    });
    const last = (await page.getByText('Entry 30.').boundingBox())!;
    const area = (await viewport(page).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(area.y + area.height + 1);
    await clampAtEnd(page, say);
    if (input === 'touch') {
      await touchFollowing(page, say);
      await touchRelease(page, say);
      await explicitTouchJump(page, say);
    }
    if (input)
      await nativeGrowth(
        page,
        (index) =>
          live.receive({
            type: 'session.output_transcript.delta',
            response_id: 'growing-answer',
            delta: streamText(index),
          }),
        input,
        cpuRate,
      );
  } catch (error) {
    await dumpScrollTrace(browser);
    throw error;
  } finally {
    await saveScrollTrace(browser, `${input ?? 'script'}-${source}-cpu${cpuRate}`);
    await browser.close();
    runtime.close();
    text.close();
  }
}

for (const scheme of ['light', 'dark'] as const)
  for (const layout of layouts)
    test(
      `the jump button shows only above the end and covers no input (${layout.name}, ${scheme})`,
      () => check(scheme, layout),
      60_000,
    );

for (const input of ['mouse', 'keyboard'] as const)
  test(
    `reading with ${input} stays above the end while a call transcript grows`,
    () => check('light', layouts[0]!, input),
    60_000,
  );

test(
  'a pending upward scroll survives a transcript mutation before its scroll event',
  () => check('light', layouts[0]!, undefined, 'mutation'),
  60_000,
);

for (const cpuRate of touchCpuRates)
  test(`reading with touch stays above the end while a call transcript grows (CPU ${cpuRate})`, async () => {
    await check('light', layouts[0]!, 'touch', 'short', cpuRate);
    await check('light', layouts[0]!, 'touch', 'resize', cpuRate);
  }, 60_000);

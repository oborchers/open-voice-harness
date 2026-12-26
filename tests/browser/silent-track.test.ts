import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { chromium } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

// What an iPhone loses shows on its loudspeaker only, so this test fixes the order of events:
// the silent track starts in the tap and plays again after a page that left had it paused.

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
`;

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        if ((JSON.parse(raw) as { type?: string }).type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        return true;
      },
      close: () => events.closed(),
    };
  },
};

type Watched = typeof window & {
  played: { element: HTMLMediaElement; inTap: boolean }[];
};

/** A microphone without hardware, and a record of every element the page plays. */
function watchedAudio() {
  const view = window as Watched;
  view.played = [];
  const play = Reflect.get<HTMLMediaElement, 'play'>(HTMLMediaElement.prototype, 'play');
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!view.played.some(({ element }) => element === this))
      view.played.push({ element: this, inTap: navigator.userActivation.isActive });
    return play.call(this);
  };
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

/** Runs inside the page: it goes away, and the phone stops the first element it played. */
function leaveAndPause() {
  Object.defineProperties(document, {
    hidden: { configurable: true, get: () => true },
    visibilityState: { configurable: true, get: () => 'hidden' },
  });
  document.dispatchEvent(new Event('visibilitychange'));
  const { element } = (window as Watched).played[0]!;
  element.pause();
  return element.paused;
}

const silentTrack = () => {
  const { element, inTap } = (window as Watched).played[0]!;
  return { inTap, paused: element.paused, attached: element.srcObject !== null };
};

test('the silent track plays again after the page left right after the tap, and ends with the call', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-silent-track-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: runtime.url });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.addInitScript(watchedAudio);
    await page.goto('/');
    await page.getByRole('button', { name: 'Start call', exact: true }).click();
    expect(await page.evaluate(leaveAndPause)).toBe(true);
    await page.waitForFunction(() => !(window as Watched).played[0]!.element.paused);
    // The call gets live behind the page that left, on the same element.
    const mute = page.getByRole('button', { name: 'Mute microphone', exact: true });
    await mute.and(page.locator(':enabled')).waitFor();
    expect(await page.evaluate(silentTrack)).toEqual({
      inTap: true,
      paused: false,
      attached: true,
    });
    await page.getByRole('button', { name: 'End call', exact: true }).click();
    await page.waitForFunction(() => (window as Watched).played[0]!.element.srcObject === null);
    expect(await page.evaluate(silentTrack)).toMatchObject({ paused: true, attached: false });
    await page.goto('about:blank');
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);

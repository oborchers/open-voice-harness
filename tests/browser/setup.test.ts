import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import type { CallStatus, LiveSocketEvents, WebRtcProvider } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';
import { geminiPeer } from '../integration/live-tool-helper';

const key = 'fixture-browser-setup-key';
const layouts = [
  { name: 'desktop-light', colorScheme: 'light', viewport: { width: 1440, height: 900 } },
  { name: 'desktop-dark', colorScheme: 'dark', viewport: { width: 1440, height: 900 } },
  {
    name: 'mobile-light',
    colorScheme: 'light',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  {
    name: 'mobile-dark',
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
] as const;

async function screenshot(page: Page, layout: string, step: string) {
  const size = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(size.document).toBeLessThanOrEqual(size.viewport);
  const output = process.env['OVH_SETUP_SCREENSHOTS'];
  if (output)
    await page.screenshot({ path: join(output, `${layout}-${step}.png`), fullPage: true });
}

async function checkBrand(region: ReturnType<Page['locator']>) {
  const logo = region.getByRole('img', { name: 'Open Voice Harness', exact: true });
  await logo.waitFor();
  expect(await region.getByText('OVH', { exact: true }).count()).toBe(0);
  const bounds = (await region.boundingBox())!;
  const mark = (await logo.boundingBox())!;
  expect(mark.x + mark.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0);
}

async function checkWorkspaceBrand(page: Page, name: string) {
  const header = page.locator('main > header');
  const sidebar = page.getByRole('navigation', { name: 'Conversations' });
  const show = header.getByRole('button', { name: 'Show conversations' });
  if (name.startsWith('mobile')) {
    await checkBrand(header);
    await show.click();
    await checkBrand(sidebar);
    await screenshot(page, name, '06-sidebar');
    await sidebar.getByRole('button', { name: 'Close conversations' }).click();
  } else {
    await checkBrand(sidebar);
    await sidebar.getByRole('button', { name: 'Hide conversations' }).click();
    await show.click();
    await checkBrand(sidebar);
  }
}

function localPeer(page: Page) {
  let connection: LiveSocketEvents | undefined;
  let connected = 0;
  const provider: WebRtcProvider = {
    async create(_session, offer) {
      const answer = await page.evaluate(async (sdp) => {
        const peer = new RTCPeerConnection();
        window.addEventListener('pagehide', () => peer.close(), { once: true });
        await peer.setRemoteDescription({ type: 'offer', sdp });
        await peer.setLocalDescription(await peer.createAnswer());
        if (peer.iceGatheringState !== 'complete')
          await new Promise<void>((ready) => {
            peer.onicegatheringstatechange = () => {
              if (peer.iceGatheringState === 'complete') ready();
            };
          });
        return peer.localDescription!.sdp;
      }, offer);
      connected++;
      return {
        answer,
        attach: (events) => {
          connection = events;
          queueMicrotask(() => events.open());
          return Promise.resolve({ send: () => true, close() {} });
        },
        close: () => Promise.resolve(),
      };
    },
  };
  return {
    provider,
    count: () => connected,
    caption(role: 'user' | 'assistant', text: string, [start, end]: readonly [number, number]) {
      if (!connection) throw new Error('GPT-Live sideband is not attached');
      const direction = role === 'user' ? 'input' : 'output';
      connection.message(
        JSON.stringify({
          type: `session.${direction}_transcript.delta`,
          delta: text,
          start_ms: start,
          end_ms: end,
        }),
      );
    },
  };
}

/** The setup flow exercises real SDP. Headless workers may have no routable local candidate pair. */
async function observeLocalAnswer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class SetupPeer extends RTCPeerConnection {
      override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
        await super.setRemoteDescription(description);
        if (description.type !== 'answer') return;
        Object.defineProperty(this, 'connectionState', { value: 'connected' });
        this.dispatchEvent(new Event('connectionstatechange'));
      }
    }
    window.RTCPeerConnection = SetupPeer;
  });
}

function setupRuntime(useEnvironment: boolean, page: Page) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-setup-'));
  const keys = new Map<string, string>();
  const rtc = localPeer(page);
  const gemini = geminiPeer();
  let modelChecks = 0;
  const launch = (port: number) =>
    start(
      { home, cwd: home, port },
      {
        ...(useEnvironment ? { liveSockets: gemini.factory } : { webRtc: rtc.provider }),
        async liveModelGet(url, auth) {
          modelChecks++;
          if ((await auth.secret()) !== key) throw new LiveCatalogError(401);
          if (useEnvironment) {
            expect(new URL(url).hostname).toBe('generativelanguage.googleapis.com');
            return {
              models: [
                {
                  name: 'models/gemini-4-live',
                  supportedGenerationMethods: ['bidiGenerateContent'],
                },
              ],
            };
          }
          expect(new URL(url).hostname).toBe('api.openai.com');
          return { data: [{ id: 'gpt-live-1.1' }] };
        },
        secrets: {
          service: 'ovh-test-setup-browser',
          native: {
            get: (_service, name) => Promise.resolve(keys.get(name) ?? null),
            set: (_service, name, value) => {
              keys.set(name, value);
              return Promise.resolve();
            },
          },
        },
      },
    );
  let runtime = launch(0);
  return {
    get url() {
      return runtime.url;
    },
    restart() {
      const port = Number(new URL(runtime.url).port);
      runtime.close();
      runtime = launch(port);
    },
    close: () => runtime.close(),
    home,
    keys,
    modelChecks: () => modelChecks,
    connected: () =>
      useEnvironment ? gemini.frames.filter(({ setup }) => setup).length : rtc.count(),
    caption(role: 'user' | 'assistant', text: string, timing: readonly [number, number]) {
      if (!useEnvironment) return rtc.caption(role, text, timing);
      gemini.emit({
        serverContent:
          role === 'user'
            ? { inputTranscription: { text } }
            : { outputTranscription: { text }, turnComplete: true },
      });
    },
  };
}

async function reachKeyStep(page: Page, name: string, useEnvironment: boolean) {
  await page.getByRole('heading', { name: 'Choose a voice provider' }).waitFor();
  expect(await page.getByRole('radio', { name: 'OpenAI GPT-Live' }).isChecked()).toBe(true);
  expect(await page.getByRole('link', { name: /Get an API key/ }).count()).toBe(2);
  if (useEnvironment) await page.getByRole('radio', { name: 'Google Gemini Live' }).check();
  await checkBrand(page.locator('header'));
  await screenshot(page, name, '01-provider');
  if (name === 'desktop-dark') await checkDarkContrast(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Connect to your voice provider' }).waitFor();
  expect(await page.getByRole('spinbutton').inputValue()).toBe('');
  await screenshot(page, name, '02-key');
  if (useEnvironment) {
    expect(await page.getByRole('checkbox', { name: /GEMINI_API_KEY/ }).isChecked()).toBe(true);
    expect(await page.locator('input[type=password]').count()).toBe(0);
    const cost = page.getByRole('spinbutton');
    await cost.press('e');
    expect(await cost.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true);
    await page.getByRole('button', { name: 'Check and save' }).click();
    await page
      .getByRole('alert')
      .getByText(/Enter a number of 0 or more/)
      .waitFor();
    await cost.fill('2.5');
  }
  const environment = page.getByRole('checkbox', { name: /GEMINI_API_KEY/ });
  if (useEnvironment) await environment.uncheck();
  await page.getByLabel('API key', { exact: true }).fill('invalid-fixture-key');
  await page.getByRole('button', { name: 'Check and save' }).click();
  await page
    .getByRole('alert')
    .getByText(/create a new key and try again/)
    .waitFor();
  if (useEnvironment) await environment.check();
  else await page.getByLabel('API key', { exact: true }).fill(key);
  await page.getByRole('button', { name: 'Check and save' }).click();
}

async function checkDarkContrast(page: Page) {
  const primary = page.getByRole('button', { name: 'Continue', exact: true });
  const ratio = () =>
    primary.evaluate(async (button) => {
      await Promise.all(button.getAnimations().map((animation) => animation.finished));
      const lightness = (color: string) =>
        (color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((sum, value, index) => {
          const channel = Number(value) / 255;
          const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          return sum + linear * [0.2126, 0.7152, 0.0722][index]!;
        }, 0);
      const { color, backgroundColor } = getComputedStyle(button);
      return (lightness(color) + 0.05) / (lightness(backgroundColor) + 0.05);
    });
  expect(await ratio()).toBeGreaterThanOrEqual(4.5);
  await primary.hover();
  expect(await ratio()).toBeGreaterThanOrEqual(4.5);
}

async function checkStartFocus(page: Page) {
  const start = page.getByRole('button', { name: 'Start conversation', exact: true });
  await page.keyboard.press('Tab');
  const focus = await start.evaluate((button) => {
    const style = getComputedStyle(button);
    return {
      active: document.activeElement === button && button.matches(':focus-visible'),
      width: style.outlineWidth,
      color: style.outlineColor,
      background: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(focus.active).toBe(true);
  expect(focus.width).toBe('2px');
  expect(focus.color).not.toBe(focus.background);
}

async function mockAudioCapture(page: Page, denyFirst: boolean) {
  await page.evaluate((deny) => {
    const devices = navigator.mediaDevices;
    let first = deny;
    devices.getUserMedia = () => {
      if (first) {
        first = false;
        return Promise.reject(new DOMException('Denied in test', 'NotAllowedError'));
      }
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = 0.3;
      tone.connect(gain).connect(destination);
      tone.start();
      const track = destination.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        void context.close();
        document.documentElement.dataset['micReleased'] = 'true';
      };
      return Promise.resolve(destination.stream);
    };
  }, denyFirst);
}

async function testMicrophone(page: Page, name: string) {
  await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
  await mockAudioCapture(page, true);
  await page.getByRole('button', { name: 'Test microphone' }).click();
  await page
    .getByRole('alert')
    .getByText(/Allow it in your browser/)
    .waitFor();
  await page.getByRole('button', { name: 'Try microphone again' }).click();
  await page.getByText('Microphone on', { exact: true }).waitFor();
  await page.locator('[role=meter]:not([aria-valuenow="0"])').waitFor();
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  expect(await next.evaluate((button) => document.activeElement === button)).toBe(true);
  await screenshot(page, name, '03-microphone');
  await next.press('Enter');
  await page.locator('html[data-mic-released=true]').waitFor();
}

const progress = (page: Page) => page.evaluate(() => localStorage.getItem('ovh.setup-progress'));

async function beginCall(page: Page) {
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByRole('button', { name: 'End call', exact: true }).waitFor();
  await page.getByText('Listening', { exact: true }).waitFor();
}

async function testFirstExchange(page: Page, name: string, app: ReturnType<typeof setupRuntime>) {
  const firstCall = page.getByRole('heading', { name: 'Start your first conversation' });
  await firstCall.waitFor();
  const provider = name === 'mobile-dark' ? 'Google Gemini Live' : 'OpenAI GPT-Live';
  await page.getByText(`${provider} receives your microphone audio`, { exact: false }).waitFor();
  expect(app.connected()).toBe(0);
  if (name === 'desktop-light') await checkStartFocus(page);
  await screenshot(page, name, '04-first-call');
  await beginCall(page);
  expect(await progress(page)).toBe('call');
  await page.getByRole('button', { name: 'End call', exact: true }).click();
  await firstCall.waitFor();
  await page.getByText(/No voice answer yet/).waitFor();
  expect(await progress(page)).toBe('call');
  expect(app.connected()).toBe(1);
  await screenshot(page, name, '04b-silent');

  app.restart();
  await page.goto(app.url);
  await firstCall.waitFor();
  await mockAudioCapture(page, false);
  await beginCall(page);
  await page.getByText(/Ask a short question after the tone/).waitFor();
  await screenshot(page, name, '05-connected');
  await checkWorkspaceBrand(page, name);

  const status = (await (
    await page.request.get(new URL('/v1/call', app.url).href)
  ).json()) as CallStatus;
  expect(status.call?.voice?.adapter).toBe(name === 'mobile-dark' ? 'gemini-live' : 'gpt-live');
  const transcript = page.getByRole('log');
  app.caption('assistant', 'Good morning.', [0, 1000]);
  await transcript.getByText('Good morning.', { exact: true }).waitFor();
  expect(await progress(page)).toBe('call');
  app.caption('user', 'Can you hear me?', [2500, 3200]);
  await transcript.getByText('Can you hear me?', { exact: true }).waitFor();
  expect(await progress(page)).toBe('call');
  if (name !== 'mobile-dark') {
    app.caption('assistant', 'Welcome.', [1200, 1800]);
    await transcript.getByText('Welcome.', { exact: false }).waitFor();
    expect(await progress(page)).toBe('call');
  }
  app.caption('assistant', 'Yes, I can hear you.', [3300, 3600]);
  await transcript.getByText('Yes, I can hear you.', { exact: true }).waitFor();
  await page.getByText(/Voice test complete/).waitFor();
  expect(await progress(page)).toBe('done');
  await screenshot(page, name, '07-answered');
  await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
  await page.getByRole('button', { name: 'Interrupt' }).waitFor();
  await page.getByRole('button', { name: 'End call', exact: true }).click();
  await page.reload();
  await page.getByRole('heading', { name: 'What can I do for you?' }).waitFor();
  expect(app.connected()).toBe(2);
}

for (const { name, ...layout } of layouts) {
  test(`fresh browser setup reaches an answered voice question on ${name}`, async () => {
    const useEnvironment = name === 'mobile-dark';
    const browser = await chromium.launch();
    const page = await browser.newPage(layout);
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    const previous = process.env['GEMINI_API_KEY'];
    if (useEnvironment) process.env['GEMINI_API_KEY'] = key;
    const app = setupRuntime(useEnvironment, page);
    try {
      page.setDefaultTimeout(7500);
      if (!useEnvironment) await observeLocalAnswer(page);
      await page.goto(app.url);
      await reachKeyStep(page, name, useEnvironment);
      await page.getByText(/API key verified/).waitFor();
      if (useEnvironment) {
        await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
        await page.reload();
      }
      await testMicrophone(page, name);
      await testFirstExchange(page, name, app);
      expect(pageErrors).toEqual([]);
      expect(app.modelChecks()).toBe(2);
      const profile = readFileSync(join(app.home, 'profiles/default/profile.toml'), 'utf8');
      expect(profile).not.toContain(key);
      if (useEnvironment) {
        expect(app.keys.size).toBe(0);
        expect(profile).toContain('env:GEMINI_API_KEY');
        expect(profile).toContain('maxCostUsd = 2.5');
      } else {
        expect([...app.keys.values()]).toEqual([key]);
        expect(profile).not.toContain('maxCostUsd');
      }
    } finally {
      await browser.close();
      app.close();
      rmSync(app.home, { recursive: true, force: true });
      if (previous === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = previous;
    }
  }, 30_000);
}

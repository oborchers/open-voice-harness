import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { FakeLive } from '@ovh/live';
import type { WebRtcProvider } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';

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

function localPeer(page: Page, connected: () => void): WebRtcProvider {
  return {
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
      connected();
      return {
        answer,
        attach: () => Promise.resolve({ send: () => true, close() {} }),
        close: () => Promise.resolve(),
      };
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
  let modelChecks = 0;
  let connected = 0;
  const runtime = start(
    { home, cwd: home, port: 0 },
    {
      ...(useEnvironment
        ? {
            live: () => {
              const adapter = new FakeLive();
              const connect = adapter.connect.bind(adapter);
              adapter.connect = (input) => {
                connected++;
                return connect(input);
              };
              return adapter;
            },
          }
        : {
            webRtc: localPeer(page, () => {
              connected++;
            }),
          }),
      async liveModelGet(url, auth) {
        modelChecks++;
        if ((await auth.secret()) !== key) throw new LiveCatalogError(401);
        if (useEnvironment) {
          expect(new URL(url).hostname).toBe('generativelanguage.googleapis.com');
          return {
            models: [
              { name: 'models/gemini-4-live', supportedGenerationMethods: ['bidiGenerateContent'] },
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
  return { runtime, home, keys, modelChecks: () => modelChecks, connected: () => connected };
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
  await page.getByRole('heading', { name: 'Connect your API key' }).waitFor();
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
  } else {
    await page.getByLabel('API key', { exact: true }).fill('invalid-fixture-key');
    await page.getByRole('button', { name: 'Check and save' }).click();
    await page
      .getByRole('alert')
      .getByText(/create a new key and try again/)
      .waitFor();
    await page.getByLabel('API key', { exact: true }).fill(key);
  }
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
  await page.getByText('API key verified', { exact: false }).waitFor();
  await mockAudioCapture(page, true);
  await page.getByRole('button', { name: 'Test microphone' }).click();
  await page
    .getByRole('alert')
    .getByText(/Allow it in your browser/)
    .waitFor();
  await page.getByRole('button', { name: 'Try microphone again' }).click();
  await page.getByText('Microphone on', { exact: true }).waitFor();
  await page.locator('[role=meter]:not([aria-valuenow="0"])').waitFor();
  await screenshot(page, name, '03-microphone');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.locator('html[data-mic-released=true]').waitFor();
}

for (const { name, ...layout } of layouts) {
  test(`fresh browser setup reaches a connected call on ${name}`, async () => {
    const useEnvironment = name === 'mobile-dark';
    const browser = await chromium.launch();
    const page = await browser.newPage(layout);
    const previous = process.env['GEMINI_API_KEY'];
    if (useEnvironment) process.env['GEMINI_API_KEY'] = key;
    const { runtime, home, keys, modelChecks, connected } = setupRuntime(useEnvironment, page);
    try {
      page.setDefaultTimeout(7500);
      if (!useEnvironment) await observeLocalAnswer(page);
      await page.goto(runtime.url);
      await reachKeyStep(page, name, useEnvironment);
      if (useEnvironment) {
        await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
        await page.reload();
      }
      await testMicrophone(page, name);
      if (useEnvironment) {
        await page.reload();
        await mockAudioCapture(page, false);
      }
      await page.getByRole('heading', { name: 'Start your first conversation' }).waitFor();
      await screenshot(page, name, '04-first-call');
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'End conversation', exact: true }).waitFor();
      await page.getByText('Listening', { exact: true }).waitFor();
      expect(await page.evaluate(() => sessionStorage.getItem('ovh.setup-progress'))).toBeNull();
      await screenshot(page, name, '05-connected');
      await checkWorkspaceBrand(page, name);
      expect(connected()).toBeGreaterThan(0);
      expect(modelChecks()).toBe(useEnvironment ? 1 : 2);
      const profile = readFileSync(join(home, 'profiles/default/profile.toml'), 'utf8');
      expect(profile).not.toContain(key);
      if (useEnvironment) {
        expect(keys.size).toBe(0);
        expect(profile).toContain('env:GEMINI_API_KEY');
        expect(profile).toContain('maxCostUsd = 2.5');
      } else {
        expect([...keys.values()]).toEqual([key]);
        expect(profile).not.toContain('maxCostUsd');
      }
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
      if (previous === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = previous;
    }
  }, 30_000);
}

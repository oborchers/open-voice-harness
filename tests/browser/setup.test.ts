import { statusArgs } from '../fixtures/tool-args';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type {
  CallStatus,
  CapabilitySettings,
  ConversationId,
  LiveSocketEvents,
  WebRtcProvider,
} from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';
import { geminiPeer } from '../integration/live-tool-helper';
import { waitAgentTask } from '../integration/agent-wait';
import { callConnectLimitMs } from '../../apps/web/state/call';

/** The page gives up on a call after `callConnectLimitMs`; leave it a margin to show why. */
const callStartBudgetMs = callConnectLimitMs + 5000;
const key = 'fixture-browser-setup-key';
const fixtureFile = 'setup-probe.txt';
const fixtureText = 'The first setup task read its file in the selected workspace.';
const fixtureRequest = `Read ${fixtureFile} and tell me what it says.`;
type Scenario = 'skip' | 'failed-check' | 'empty' | 'runnerless' | 'connect';
const layouts = [
  {
    name: 'desktop-light',
    scenario: 'skip',
    colorScheme: 'light',
    viewport: { width: 1440, height: 900 },
  },
  {
    name: 'desktop-dark',
    scenario: 'failed-check',
    colorScheme: 'dark',
    viewport: { width: 1440, height: 900 },
  },
  {
    name: 'mobile-light',
    scenario: 'empty',
    colorScheme: 'light',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  {
    name: 'mobile-dark',
    scenario: 'connect',
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  {
    name: 'mobile-light-runnerless',
    scenario: 'runnerless',
    colorScheme: 'light',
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

function agentPeer(scenario: Scenario) {
  const methods: string[] = [];
  const launches: { cwd: string; args: readonly string[] }[] = [];
  const errors: unknown[] = [];
  const processes: NonNullable<NonNullable<Parameters<typeof start>[1]>['agents']>['processes'] = {
    open(launch, events) {
      launches.push({ cwd: launch.cwd, args: [...launch.args] });
      if (scenario === 'failed-check')
        return Promise.reject(new Error('Fixture agent has no active sign-in'));
      return Promise.resolve({
        close() {},
        send(raw) {
          queueMicrotask(() => {
            try {
              const { id, method } = JSON.parse(raw) as { id?: number; method: string };
              if (id === undefined) return;
              methods.push(method);
              const results = {
                initialize: { protocolVersion: 1 },
                'session/new': { sessionId: 'setup-peer' },
                'session/prompt': { stopReason: 'end_turn' },
              };
              if (method === 'session/prompt') {
                if (!raw.includes(fixtureFile)) throw new Error('Setup task omitted the fixture');
                events.line(
                  JSON.stringify({
                    method: 'session/update',
                    params: {
                      sessionId: 'setup-peer',
                      update: {
                        sessionUpdate: 'agent_message_chunk',
                        content: {
                          type: 'text',
                          text: readFileSync(join(launch.cwd, fixtureFile), 'utf8'),
                        },
                      },
                    },
                  }),
                );
              }
              events.line(JSON.stringify({ id, result: results[method as keyof typeof results] }));
            } catch (error) {
              errors.push(error);
            }
          });
        },
      });
    },
  };
  return { processes, methods, launches, errors };
}

function setupRuntime(useEnvironment: boolean, page: Page, scenario: Scenario) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-setup-')));
  const agent = agentPeer(scenario);
  if (scenario === 'connect') writeFileSync(join(home, fixtureFile), fixtureText);
  const keys = new Map<string, string>();
  const rtc = localPeer(page);
  const gemini = geminiPeer();
  let modelChecks = 0;
  const launch = (port: number) =>
    start(
      { home, cwd: home, port },
      {
        ...(useEnvironment ? { liveSockets: gemini.factory } : { webRtc: rtc.provider }),
        hasProgram: (name) =>
          scenario === 'runnerless'
            ? name === 'pi'
            : scenario !== 'empty' && ['pi', 'codex', 'npx'].includes(name),
        agents: { processes: agent.processes },
        dispatcherModel: {
          turn: () => Promise.reject(new Error('Setup must not dispatch work on its own')),
        },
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
          return { data: [{ id: scenario === 'empty' ? 'gpt-live-1.1' : 'gpt-live-1.2' }] };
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
    get runtime() {
      return runtime;
    },
    restart() {
      const port = Number(new URL(runtime.url).port);
      runtime.close();
      runtime = launch(port);
    },
    useLocalDispatcher() {
      if (scenario !== 'failed-check') return;
      const path = join(home, 'profiles/default/profile.toml');
      const profile = readFileSync(path, 'utf8');
      writeFileSync(
        path,
        profile.replace(
          '[profile.live.adapters.gpt-live]',
          '[profile.live.adapters.gpt-live]\ndelegation = "client"',
        ) +
          '\n[profile.dispatcher]\nadapter = "openai-compatible"\nmodel = "fixture-dispatcher"\nbase_url = "http://127.0.0.1:1/v1"\n',
      );
    },
    close: () => runtime.close(),
    home,
    keys,
    agent,
    gemini,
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

type SetupRuntime = ReturnType<typeof setupRuntime>;
const progress = (page: Page) => page.evaluate(() => localStorage.getItem('ovh.setup-progress'));

/**
 * Starting a call loads audio worklets, opens the socket and negotiates WebRTC. On a loaded
 * runner this takes several seconds, while the page shows "Connecting…". The page gives up
 * itself after `callConnectLimitMs`, so one budget covers success and the page's own error.
 */
async function beginCall(page: Page, name = 'Start conversation') {
  await page.getByRole('button', { name, exact: true }).click();
  const listening = page.getByText('Listening', { exact: true });
  // Only the first-call step shows the page's own start error; the workspace has other alerts.
  const failure =
    name === 'Start conversation'
      ? page
          .getByRole('main')
          .filter({ has: page.getByRole('heading', { name: 'Start your first conversation' }) })
          .getByRole('alert')
      : undefined;
  try {
    await (failure ? listening.or(failure) : listening)
      .first()
      .waitFor({ timeout: callStartBudgetMs });
  } catch (error) {
    const status = (await page.getByRole('status').allInnerTexts()).join(' | ');
    throw new Error(`The call did not start within ${callStartBudgetMs} ms. Status: ${status}`, {
      cause: error,
    });
  }
  const problem = failure && !(await listening.isVisible()) ? await failure.allInnerTexts() : [];
  if (problem.length) throw new Error(`The call did not start: ${problem.join(' | ')}`);
  await page.getByRole('button', { name: 'End call', exact: true }).waitFor();
}

async function endCall(page: Page) {
  await page.getByRole('button', { name: 'End call', exact: true }).click();
  await page.waitForFunction(async () => {
    const response = await fetch('/v1/call');
    return response.ok && ((await response.json()) as CallStatus).call === null;
  });
}

async function testFirstExchange(page: Page, name: string, app: SetupRuntime) {
  const firstCall = page.getByRole('heading', { name: 'Start your first conversation' });
  await firstCall.waitFor();
  const provider = name === 'mobile-dark' ? 'Google Gemini Live' : 'OpenAI GPT-Live';
  await page.getByText(`${provider} receives your microphone audio`, { exact: false }).waitFor();
  expect(app.connected()).toBe(0);
  if (name === 'desktop-light') await checkStartFocus(page);
  await screenshot(page, name, '04-first-call');
  await beginCall(page);
  expect(await progress(page)).toBe('call');
  await endCall(page);
  await firstCall.waitFor();
  await page.getByText(/No voice answer yet/).waitFor();
  expect(await progress(page)).toBe('call');
  expect(app.connected()).toBe(1);
  await screenshot(page, name, '04b-silent');

  app.useLocalDispatcher();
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
  if (!status.call) throw new Error('The guided call was not reported by the server');
  expect(status.call.voice?.adapter).toBe(name === 'mobile-dark' ? 'gemini-live' : 'gpt-live');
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
  expect(await progress(page)).toBe('agents');
  expect(app.agent.launches).toEqual([]);
  await page.getByRole('heading', { name: 'Add your coding agents' }).waitFor({ state: 'hidden' });
  await screenshot(page, name, '07-answered');
  await page.getByRole('button', { name: 'Mute microphone' }).click();
  await page.getByRole('button', { name: 'Unmute microphone' }).click();
  await page.getByRole('button', { name: 'Turn sound off', exact: true }).waitFor();
  await endCall(page);
  await page.getByRole('heading', { name: 'Add your coding agents' }).waitFor();
  await page.reload();
  expect(app.connected()).toBe(2);
  return status.call.conversationId;
}

const addAgent = (page: Page, name: 'Pi' | 'Codex') =>
  page.getByRole('button', { name: `Add agent ${name}`, exact: true });

async function agentSettings(page: Page): Promise<CapabilitySettings> {
  const response = await page.request.get(new URL('/v1/settings/capabilities', page.url()).href);
  expect(response.ok()).toBe(true);
  return (await response.json()) as CapabilitySettings;
}

async function expectNoAgentWork(app: SetupRuntime) {
  expect((await app.runtime.agents.tasks()).tasks).toEqual([]);
  expect(app.agent.methods.filter((method) => method === 'session/prompt')).toEqual([]);
}

async function openAgentSettings(page: Page) {
  const show = page.getByRole('button', { name: 'Show conversations' });
  if (await show.isVisible()) await show.click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Voice and preferences' }).click();
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.getByRole('heading', { name: 'Coding agents', exact: true }).waitFor();
}

async function skipAgents(page: Page, name: string, app: SetupRuntime) {
  await addAgent(page, 'Pi').focus();
  await page.keyboard.press('Tab');
  await pressFocusedSkip(page);
  await page.reload();
  await page.getByRole('heading', { name: 'Add your coding agents' }).waitFor({ state: 'hidden' });
  expect(await progress(page)).toBe('done');
  expect(app.agent.launches).toEqual([]);
  await screenshot(page, name, '09-skipped');
  await openAgentSettings(page);
  await addAgent(page, 'Pi').click();
  await page.getByRole('button', { name: 'Remove agent Pi' }).waitFor();
  const settings = await agentSettings(page);
  expect(settings.agentTargets?.map(({ name }) => name)).toEqual(['pi']);
  expect(settings.tokens).toEqual([]);
  expect(app.agent.launches).toEqual([]);
  await expectNoAgentWork(app);
}

async function connectAgent(
  page: Page,
  name: string,
  app: SetupRuntime,
  fail: boolean,
  conversation: ConversationId,
) {
  await addAgent(page, 'Pi').press('Enter');
  const remove = page.getByRole('button', { name: 'Remove agent Pi' });
  await remove.waitFor();
  expect(
    await remove.evaluate(
      (button) => document.activeElement === button && button.matches(':focus-visible'),
    ),
  ).toBe(true);
  const voice = page.getByRole('switch', { name: 'Allow voice handoffs to Pi' });
  await page
    .getByText('Incoming handoffs from connected programs are off for this agent.')
    .waitFor();
  await page.getByText(app.home, { exact: true }).waitFor();
  let settings = await agentSettings(page);
  expect(settings.agentTargets).toMatchObject([
    {
      name: 'pi',
      voice: fail ? 'ask-to-enable' : 'allowed',
      handWork: false,
      workingFolder: app.home,
    },
  ]);
  expect(settings.tokens).toEqual([]);
  expect(app.agent.launches).toEqual([]);
  if (fail) {
    expect(await voice.getAttribute('aria-checked')).toBe('false');
    await voice.press('Space');
  } else {
    expect(await voice.count()).toBe(0);
  }
  const check = page.getByRole('button', { name: 'Check connection for pi' });
  await page.getByText(/launcher may download the adapter/i).waitFor();
  await check.click();
  await page
    .getByText(fail ? /did not complete the connection check/ : /Model sign-in is still unverified/)
    .waitFor();
  settings = await agentSettings(page);
  expect(settings.agentTargets).toMatchObject([{ name: 'pi', voice: 'allowed', handWork: false }]);
  expect(settings.tokens).toEqual([]);
  if (fail) expect(settings.agentTargets?.[0]?.voiceWork).toBe(true);
  expect(app.agent.launches).toHaveLength(1);
  expect(app.agent.launches[0]?.cwd).toBe(app.home);
  expect(app.agent.launches[0]?.args[0]).toBe('--yes');
  expect(app.agent.launches[0]?.args[1]).toStartWith('pi-acp@');
  expect(app.agent.methods).toEqual(fail ? [] : ['initialize']);
  await expectNoAgentWork(app);
  if (!fail) {
    const preference = page.getByLabel('Default agent for new work');
    await preference.selectOption('pi');
    await page.waitForFunction(async () => {
      const settings = (await (
        await fetch('/v1/settings/capabilities')
      ).json()) as CapabilitySettings;
      return settings.preferredAgent === 'pi';
    });
  }
  await screenshot(page, name, fail ? '09-check-failed' : '09-checked');
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await done.waitFor();
  expect(
    await done.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      return bounds.top >= 0 && bounds.bottom <= window.innerHeight;
    }),
  ).toBe(true);
  await screenshot(page, name, '10-finish');
  if (fail) {
    await remove.press('Enter');
    const add = addAgent(page, 'Pi');
    await add.waitFor();
    expect(await add.evaluate((button) => document.activeElement === button)).toBe(true);
    await page.keyboard.press('Tab');
    await pressFocusedSkip(page);
    expect((await agentSettings(page)).agentTargets).toEqual([]);
    await expectNoAgentWork(app);
  } else {
    await done.click();
  }
  await page.reload();
  expect(await progress(page)).toBe('done');
  if (!fail) await useSelectedAgent(page, app, conversation);
}

async function useSelectedAgent(page: Page, app: SetupRuntime, original: ConversationId) {
  await mockAudioCapture(page, false);
  await page.getByRole('button', { name: 'Show conversations' }).click();
  await page
    .getByRole('navigation', { name: 'Conversations' })
    .getByRole('button', { name: 'Can you hear me?', exact: true })
    .click();
  await beginCall(page, 'Start call');
  const status = (await (
    await page.request.get(new URL('/v1/call', app.url).href)
  ).json()) as CallStatus;
  expect(status.call?.conversationId).toBe(original);
  const conversation = app.runtime.messages.ports.sessionId;
  const frame = app.gemini.frames.filter(({ setup }) => setup).at(-1);
  expect(JSON.stringify(frame)).toContain('agent_submit');
  await expectNoAgentWork(app);
  app.caption('user', fixtureRequest, [0, 1000]);
  await page.getByRole('log').getByText(fixtureRequest, { exact: true }).waitFor();
  const id = 'first-agent-request';
  const result = app.gemini.result(id);
  app.gemini.call({
    id,
    name: 'agent_submit',
    args: { agent: null, prompt: fixtureRequest, idempotency_key: id },
  });
  const response = (await result).response.output as { status: string; result: { taskId: string } };
  expect(response.status).toBe('succeeded');
  const taskId = parseId('task', response.result.taskId);
  await waitAgentTask(app.runtime.store, taskId, 'completed');
  expect((await app.runtime.agents.tasks()).tasks).toMatchObject([{ agent: 'pi' }]);
  await endCall(page);
  await page.reload();
  expect(app.runtime.messages.ports.sessionId).toBe(conversation);
  const retrieved = await app.runtime.tools.invoke('status', statusArgs(taskId));
  expect(JSON.parse(retrieved.text)).toMatchObject({ result: { output: fixtureText } });
  expect(app.agent.methods.filter((method) => method === 'session/prompt')).toEqual([
    'session/prompt',
  ]);
  expect((await agentSettings(page)).tokens).toEqual([]);
}

async function pressFocusedSkip(page: Page) {
  const skip = page.getByRole('button', { name: 'Skip', exact: true });
  expect(
    await skip.evaluate(
      (button) => document.activeElement === button && button.matches(':focus-visible'),
    ),
  ).toBe(true);
  await page.keyboard.press('Enter');
}

async function skipRemoteAgentSetup(page: Page, name: string) {
  const errors: unknown[] = [];
  // A remote browser is refused on every read, also on the one the event stream starts.
  const settings = '**/v1/settings/capabilities';
  await page.route(settings, (route) =>
    route.fulfill({ status: 403 }).catch((error: unknown) => void errors.push(error)),
  );
  try {
    await page.reload();
    await page.getByText('Open the server’s local address to add agents in Settings.').waitFor();
    expect(await progress(page)).toBe('agents');
    await screenshot(page, name, '09-settings-forbidden');
    await page.keyboard.press('Tab');
    await pressFocusedSkip(page);
  } finally {
    await page.unroute(settings);
    expect(errors).toEqual([]);
  }
}

async function testAgentStep(
  page: Page,
  name: string,
  scenario: Scenario,
  app: SetupRuntime,
  conversation: ConversationId,
) {
  const heading = page.getByRole('heading', { name: 'Add your coding agents' });
  await heading.waitFor();
  expect(await progress(page)).toBe('agents');
  await page
    .getByText(/Optional\. Connect a coding agent from the computer running Open Voice Harness/)
    .waitFor();
  if (scenario === 'empty' || scenario === 'runnerless') {
    await page.getByText('No compatible coding agents with a launcher were found.').waitFor();
    expect(await page.getByRole('button', { name: /Add agent/ }).count()).toBe(0);
    await screenshot(page, name, '08-no-agents');
    if (scenario === 'empty') await skipRemoteAgentSetup(page, name);
    else await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await page.reload();
    expect(await progress(page)).toBe('done');
    await heading.waitFor({ state: 'hidden' });
    if (scenario === 'runnerless') {
      await openAgentSettings(page);
      await page.getByText(/Program found. Install Node.js for npx/).waitFor();
      expect(await addAgent(page, 'Pi').count()).toBe(0);
    }
    await expectNoAgentWork(app);
    return;
  }
  await addAgent(page, 'Pi').waitFor();
  await addAgent(page, 'Codex').waitFor();
  await page
    .getByText(/Sign-in is unverified/i)
    .first()
    .waitFor();
  expect(app.agent.launches).toEqual([]);
  await screenshot(page, name, '08-agents');
  if (scenario === 'skip') await skipAgents(page, name, app);
  else await connectAgent(page, name, app, scenario === 'failed-check', conversation);
}

// The timeout fits three call starts at the full budget plus the rest of the flow.
for (const { name, scenario, ...layout } of layouts) {
  test(`fresh browser setup reaches an answered voice question and handles ${scenario} on ${name}`, async () => {
    const useEnvironment = name === 'mobile-dark';
    const browser = await chromium.launch();
    const page = await browser.newPage(layout);
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    const previous = process.env['GEMINI_API_KEY'];
    if (useEnvironment) process.env['GEMINI_API_KEY'] = key;
    const app = setupRuntime(useEnvironment, page, scenario);
    try {
      page.setDefaultTimeout(7500);
      if (!useEnvironment) await observeLocalAnswer(page);
      await page.goto(app.url);
      await reachKeyStep(page, name, useEnvironment);
      await page.getByText(/API key verified/).waitFor();
      if (!useEnvironment && scenario === 'empty')
        await page
          .getByText(
            'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
          )
          .waitFor();
      if (useEnvironment) {
        await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
        await page.reload();
      }
      await testMicrophone(page, name);
      const conversation = await testFirstExchange(page, name, app);
      await testAgentStep(page, name, scenario, app, conversation);
      expect(pageErrors).toEqual([]);
      expect(app.agent.errors).toEqual([]);
      // These scenarios open the default Models page after completing setup.
      const opensModels = scenario === 'skip' || scenario === 'runnerless';
      expect(app.modelChecks()).toBe(opensModels ? 3 : 2);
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
  }, 100_000);
}

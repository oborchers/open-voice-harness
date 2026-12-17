import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallStatus, LiveSocketFactory, WebRtcProvider } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

interface AudioProbe {
  blocked: boolean;
  missingInput: boolean;
  missingOutput: boolean;
  inputs: string[];
  outputs: { kind: 'context' | 'element'; id: string }[];
  contexts: AudioContext[];
  tracks: MediaStreamTrack[];
}

type ProbeWindow = typeof window & {
  audioProbe: AudioProbe;
  providerPeer?: RTCPeerConnection;
};

function simulateAudio(supported: boolean) {
  const view = window as ProbeWindow;
  const probe: AudioProbe = {
    blocked: false,
    missingInput: false,
    missingOutput: false,
    inputs: [],
    outputs: [],
    contexts: [],
    tracks: [],
  };
  view.audioProbe = probe;
  const NativeAudioContext = AudioContext;
  globalThis.AudioContext = class extends NativeAudioContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      probe.contexts.push(this);
    }
  };
  if (supported) {
    Object.defineProperty(AudioContext.prototype, 'setSinkId', {
      value: (id: string) => route('context', id),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      value: (id: string) => route('element', id),
    });
  } else {
    Reflect.deleteProperty(NativeAudioContext.prototype, 'setSinkId');
    Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId');
  }

  function route(kind: 'context' | 'element', id: string) {
    probe.outputs.push({ kind, id });
    return probe.missingOutput && id === 'headset-out'
      ? Promise.reject(new DOMException('Output disconnected', 'NotFoundError'))
      : Promise.resolve();
  }

  const media = navigator.mediaDevices;
  const info = (
    kind: MediaDeviceKind,
    deviceId: string,
    label: string,
    groupId: string,
  ): MediaDeviceInfo => ({ kind, deviceId, label, groupId, toJSON: () => ({ deviceId }) });
  media.enumerateDevices = () =>
    Promise.resolve([
      info(
        'audioinput',
        'speaker-in',
        'Built-in microphone with a long audio device name reported by the browser',
        'speaker',
      ),
      info('audiooutput', 'default', 'System output', 'speaker'),
      info('audiooutput', 'speaker-out', 'Built-in speaker', 'speaker'),
      ...(!probe.missingInput
        ? [info('audioinput', 'headset-in', 'Headset microphone', 'headset')]
        : []),
      ...(!probe.missingOutput
        ? [info('audiooutput', 'headset-out', 'Headset output', 'headset')]
        : []),
    ]);
  media.getUserMedia = async ({ audio } = {}) => {
    const constraint = typeof audio === 'object' && audio.deviceId;
    const id =
      (typeof constraint === 'object' && !Array.isArray(constraint) && constraint.exact) || '';
    if (typeof id !== 'string') throw new Error('Expected a single microphone ID');
    probe.inputs.push(id);
    if (probe.blocked) throw new DOMException('Microphone access refused', 'NotAllowedError');
    if (probe.missingInput && id === 'headset-in')
      throw new DOMException('Microphone disconnected', 'NotFoundError');
    const source = new NativeAudioContext();
    const tone = source.createOscillator();
    const destination = source.createMediaStreamDestination();
    tone.connect(destination);
    tone.start();
    await source.resume();
    const track = destination.stream.getAudioTracks()[0]!;
    probe.tracks.push(track);
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      if (source.state !== 'closed') void source.close();
    };
    track.getSettings = () => ({
      deviceId: id || 'speaker-in',
      groupId: id === 'headset-in' ? 'headset' : 'speaker',
    });
    return destination.stream;
  };
}

function observeAudio(page: Page) {
  return page.evaluate(() => {
    const { inputs, outputs, contexts, tracks } = (window as ProbeWindow).audioProbe;
    return {
      inputs,
      outputs,
      liveContexts: contexts.filter(({ state }) => state !== 'closed').length,
      liveTracks: tracks.filter(({ readyState }) => readyState === 'live').length,
    };
  });
}

function devicesChanged(page: Page, missingInput: boolean, missingOutput: boolean) {
  return page.evaluate(
    ({ missingInput, missingOutput }) => {
      Object.assign((window as ProbeWindow).audioProbe, { missingInput, missingOutput });
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    },
    { missingInput, missingOutput },
  );
}

function fakeProvider(peer: Page) {
  let starts = 0;
  let opens = 0;
  let catalogReads = 0;
  const providerErrors: string[] = [];
  const liveSockets: LiveSocketFactory = {
    open(events) {
      opens++;
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const message = JSON.parse(raw) as { type: string };
          if (message.type === 'session.start') {
            starts++;
            events.message(
              JSON.stringify({ type: 'session.started', session: { id: 'local-call' } }),
            );
          }
          if (message.type === 'session.close')
            events.message(JSON.stringify({ type: 'session.closed', usage: { seconds: 0 } }));
          return true;
        },
        close() {
          events.closed();
        },
      };
    },
  };
  const webRtc: WebRtcProvider = {
    async create(_session, offer) {
      starts++;
      try {
        const answer = await peer.evaluate(async (offer) => {
          const view = window as ProbeWindow;
          const rtc = new RTCPeerConnection();
          view.providerPeer = rtc;
          const context = new AudioContext();
          const source = context.createOscillator();
          const destination = context.createMediaStreamDestination();
          source.connect(destination);
          source.start();
          await rtc.setRemoteDescription({ type: 'offer', sdp: offer });
          rtc.addTrack(destination.stream.getAudioTracks()[0]!, destination.stream);
          await rtc.setLocalDescription(await rtc.createAnswer());
          if (rtc.iceGatheringState !== 'complete') {
            await new Promise<void>((resolve) => {
              rtc.onicegatheringstatechange = () => {
                if (rtc.iceGatheringState === 'complete') resolve();
              };
            });
          }
          return rtc.localDescription!.sdp;
        }, offer);
        return {
          id: 'local-call',
          answer,
          attach(events) {
            opens++;
            queueMicrotask(() => events.open());
            return Promise.resolve({ send: () => true, close() {} });
          },
          async close() {
            if (!peer.isClosed())
              await peer.evaluate(() => (window as ProbeWindow).providerPeer?.close());
          },
        };
      } catch (error) {
        providerErrors.push(String(error));
        throw error;
      }
    },
  };
  return {
    ports: {
      liveSockets,
      webRtc,
      liveModelGet: () => {
        catalogReads++;
        return Promise.reject(new Error('Offline test'));
      },
    },
    evidence: () => ({ opens, starts, catalogReads, providerErrors }),
  };
}

async function currentCall(page: Page) {
  const response = await page.request.get(new URL('/v1/call', page.url()).href);
  expect(response.status()).toBe(200);
  return ((await response.json()) as CallStatus).call;
}

async function choose(page: Page, field: string, option: string) {
  const picker = page.getByRole('combobox', { name: field, exact: true });
  await picker.press('Enter');
  await page.getByRole('option', { name: option, exact: true }).click();
}

function testMicrophone(page: Page) {
  return page.getByRole('button', { name: /^(Test microphone|Try microphone again)$/ });
}

async function exerciseLocalTools(page: Page) {
  await choose(page, 'Microphone', 'Headset microphone');
  await choose(page, 'Audio output', 'Headset output');
  expect(await observeAudio(page)).toEqual({
    inputs: [],
    outputs: [],
    liveTracks: 0,
    liveContexts: 0,
  });

  await page.evaluate(() => {
    (window as ProbeWindow).audioProbe.blocked = true;
  });
  await testMicrophone(page).press('Enter');
  await page
    .getByRole('alert')
    .filter({ hasText: /microphone access/i })
    .waitFor();
  expect(await observeAudio(page)).toMatchObject({
    inputs: ['headset-in'],
    liveTracks: 0,
    liveContexts: 0,
  });

  await page.evaluate(() => {
    (window as ProbeWindow).audioProbe.blocked = false;
  });
  await testMicrophone(page).press('Enter');
  await page.waitForFunction(
    () => Number(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')) > 0,
  );
  expect(await observeAudio(page)).toMatchObject({
    inputs: ['headset-in', 'headset-in'],
    liveTracks: 1,
  });
  await page.getByRole('button', { name: 'Stop microphone test', exact: true }).press('Enter');
  expect(await observeAudio(page)).toMatchObject({ liveTracks: 0, liveContexts: 0 });
  await page.getByRole('button', { name: 'Play test sound', exact: true }).press('Enter');
  await page.waitForFunction(() => (window as ProbeWindow).audioProbe.outputs.length > 0);
  expect((await observeAudio(page)).outputs).toContainEqual({ kind: 'context', id: 'headset-out' });

  await testMicrophone(page).press('Enter');
  await page.getByRole('button', { name: 'Stop microphone test', exact: true }).waitFor();
  await page.waitForFunction(
    () => Number(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')) > 0,
  );
  await page.getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('heading', { name: 'Approvals', exact: true, level: 2 }).waitFor();
  expect(await observeAudio(page)).toMatchObject({ liveTracks: 0, liveContexts: 0 });
}

async function startCallFromSettings(page: Page) {
  await page.getByRole('button', { name: 'Back to app', exact: true }).click();
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page
    .getByRole('region', { name: 'Current call' })
    .getByRole('button', { name: /^(End call|Cancel)$/ })
    .waitFor();
  // The server reports the call ready once the provider has opened.
  for (let tries = 0; (await currentCall(page))?.state !== 'ready'; tries++) {
    if (tries > 75) throw new Error('The call never became ready');
    await page.waitForTimeout(100);
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Voice and preferences', exact: true }).click();
  await page.getByRole('link', { name: 'Device', exact: true }).click();
  await page.getByRole('combobox', { name: 'Microphone', exact: true }).waitFor();
}

for (const transport of ['websocket', 'webrtc'] as const) {
  test(`local tests and a ${transport} call use the browser's selected audio devices`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-browser-device-'));
    const browser = await chromium.launch({ timeout: 5000 });
    const main = await browser.newPage({
      viewport: { width: 1200, height: 900 },
      colorScheme: 'light',
    });
    const other = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: 'dark',
      hasTouch: true,
    });
    const observer = await other.newPage();
    const peer = await other.newPage();
    const provider = fakeProvider(peer);
    const pageErrors: string[] = [];
    main.on('pageerror', (error) => pageErrors.push(error.message));
    observer.on('pageerror', (error) => pageErrors.push(error.message));
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
earcons=false
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="fake"
transport="${transport}"
[profile.detector]
implementation="manual"
`,
    );
    const runtime = startTestRuntime({ home, cwd: home, port: 0 }, provider.ports);
    try {
      await main.addInitScript(simulateAudio, true);
      await observer.addInitScript(simulateAudio, false);
      for (const page of [main, observer, peer]) page.setDefaultTimeout(7500);
      await peer.route('**/peer-fixture', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<title>Loopback peer</title>' }),
      );
      await peer.goto(runtime.url + 'peer-fixture');
      await main.goto(runtime.url + 'settings/device');
      await exerciseLocalTools(main);
      expect(await currentCall(main)).toBeNull();
      expect(provider.evidence()).toEqual({
        opens: 0,
        starts: 0,
        catalogReads: 0,
        providerErrors: [],
      });
      expect(
        runtime.store
          .events(0)
          .filter(({ type }) => ['call.started', 'conversation.transcript'].includes(type)),
      ).toEqual([]);

      await observer.goto(runtime.url + 'settings/device');
      const otherMicrophone = observer.getByRole('combobox', { name: 'Microphone', exact: true });
      await otherMicrophone.waitFor();
      expect(await otherMicrophone.innerText()).toBe('System default');
      await otherMicrophone.press('Enter');
      const option = observer.getByRole('option', { name: /Built-in microphone with a long/ });
      await option.waitFor();
      expect(
        await option.evaluate((node) => {
          const menu = node.closest('[role=listbox]')!;
          const text = node.querySelector('span')!;
          return (
            menu.getBoundingClientRect().right <= innerWidth &&
            text.getBoundingClientRect().width <= node.clientWidth
          );
        }),
      ).toBe(true);
      await observer.keyboard.press('Escape');
      expect(
        await observer.getByRole('combobox', { name: 'Audio output', exact: true }).count(),
      ).toBe(0);
      await observer.getByText('Your browser manages audio output.', { exact: false }).waitFor();

      await main.goto(runtime.url + 'settings/device');
      const microphone = main.getByRole('combobox', { name: 'Microphone', exact: true });
      const output = main.getByRole('combobox', { name: 'Audio output', exact: true });
      await output.waitFor();
      expect(await microphone.innerText()).toBe('Headset microphone');
      expect(await output.innerText()).toBe('Headset output');

      await startCallFromSettings(main);
      const call = (await currentCall(main))!;
      expect(call).not.toBeNull();
      expect(await testMicrophone(main).isEnabled()).toBe(false);
      expect(await main.getByRole('meter', { name: 'Input level' }).count()).toBe(0);
      expect(await main.getByText('Microphone off', { exact: true }).count()).toBe(0);
      await main
        .getByText('End the call before testing the microphone.', { exact: true })
        .waitFor();
      expect(await observeAudio(main)).toMatchObject({ inputs: ['headset-in'], liveTracks: 1 });
      const kind = transport === 'webrtc' ? 'element' : 'context';
      await main.waitForFunction(
        (kind) =>
          (window as ProbeWindow).audioProbe.outputs.some(
            (entry) => entry.kind === kind && entry.id === 'headset-out',
          ),
        kind,
      );
      await devicesChanged(main, true, false);
      await main.waitForFunction(() => {
        const { inputs, tracks } = (window as ProbeWindow).audioProbe;
        return inputs.at(-1) === '' && tracks.length === 2 && tracks[0]?.readyState === 'ended';
      });
      expect(await observeAudio(main)).toMatchObject({
        inputs: ['headset-in', 'headset-in', ''],
        liveTracks: 1,
      });
      expect(
        (await observeAudio(main)).outputs.filter((item) => item.kind === kind).at(-1)?.id,
      ).toBe('headset-out');
      expect((await currentCall(main))?.id).toBe(call.id);
      expect(provider.evidence()).toMatchObject({ opens: 1, starts: 1, providerErrors: [] });

      await main.getByRole('button', { name: 'End call', exact: true }).click();
      await main
        .getByRole('button', { name: 'End call', exact: true })
        .waitFor({ state: 'hidden' });
      await main.goto(runtime.url + 'settings/device');
      await devicesChanged(main, true, true);
      await microphone.filter({ hasText: 'Saved microphone unavailable' }).waitFor();
      await output.filter({ hasText: 'Saved output unavailable' }).waitFor();
      await testMicrophone(main).press('Enter');
      await main.getByRole('button', { name: 'Stop microphone test', exact: true }).press('Enter');
      expect(await observeAudio(main)).toMatchObject({
        inputs: ['headset-in', ''],
        liveTracks: 0,
      });
      await main.getByRole('button', { name: 'Play test sound', exact: true }).press('Enter');
      await main.getByText('Playing on the system default.', { exact: false }).waitFor();
      expect((await observeAudio(main)).outputs).toEqual([
        { kind: 'context', id: 'headset-out' },
        { kind: 'context', id: '' },
      ]);
      await choose(main, 'Microphone', 'System default');
      await choose(main, 'Audio output', 'System default');
      await microphone.filter({ hasText: 'System default' }).waitFor();
      await output.filter({ hasText: 'System default' }).waitFor();
      expect(await microphone.innerText()).toBe('System default');
      expect(await output.innerText()).toBe('System default');
      await testMicrophone(main).press('Enter');
      await main.getByRole('button', { name: 'Stop microphone test', exact: true }).press('Enter');
      expect((await observeAudio(main)).inputs).toEqual(['headset-in', '', '']);
      await main.getByRole('button', { name: 'Play test sound', exact: true }).press('Enter');
      await main.waitForFunction(() => (window as ProbeWindow).audioProbe.outputs.length === 3);
      expect((await observeAudio(main)).outputs.at(-1)).toEqual({ kind: 'context', id: '' });
      expect(pageErrors).toEqual([]);
    } finally {
      runtime.close();
      await browser.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 35_000);
}

test('the next call limits show the effective source across browsers and can be turned off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-call-limits-'));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(home, { force: true, recursive: true }),
  ];
  try {
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile.idle]\nsafetyCloseAfterSeconds=125\nmaxCallSeconds=240\n',
    );
    const runtime = startTestRuntime({ home, cwd: home, port: 0 });
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const path = runtime.url + 'settings/models';
    const editor = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pageErrors: string[] = [];
    editor.on('pageerror', (error) => pageErrors.push(error.message));
    phone.on('pageerror', (error) => pageErrors.push(error.message));
    editor.setDefaultTimeout(7500);
    phone.setDefaultTimeout(7500);
    await editor.goto(path);
    const form = editor.getByRole('form', { name: 'Call time limits' });
    await form.getByText('Next call: 125 s · Global configuration', { exact: true }).waitFor();
    await form.getByText('Next call: 240 s · Global configuration', { exact: true }).waitFor();
    await form.getByText(/next call for this working folder across browsers/).waitFor();
    await form.getByRole('spinbutton', { name: 'End after inactivity (seconds)' }).fill('173');
    await form.getByRole('spinbutton', { name: 'Maximum call duration (seconds)' }).fill('0');
    await form.getByRole('button', { name: 'Save call time limits' }).press('Enter');
    await form.getByText('Next call: 173 s · Working folder settings', { exact: true }).waitFor();
    await form.getByText('Next call: Off · Working folder settings', { exact: true }).waitFor();

    await phone.goto(path);
    const sameLimits = phone.getByRole('form', { name: 'Call time limits' });
    await sameLimits
      .getByText('Next call: 173 s · Working folder settings', { exact: true })
      .waitFor();
    await sameLimits
      .getByText('Next call: Off · Working folder settings', { exact: true })
      .waitFor();
    expect(
      await sameLimits
        .getByRole('spinbutton', { name: 'Maximum call duration (seconds)' })
        .inputValue(),
    ).toBe('0');
    await sameLimits.getByRole('button', { name: 'Use inherited limits' }).tap();
    await sameLimits
      .getByText('Next call: 125 s · Global configuration', { exact: true })
      .waitFor();
    await sameLimits
      .getByText('Next call: 240 s · Global configuration', { exact: true })
      .waitFor();
    await editor.reload();
    await form.getByText('Next call: 125 s · Global configuration', { exact: true }).waitFor();
    expect(
      await form.getByRole('spinbutton', { name: 'End after inactivity (seconds)' }).inputValue(),
    ).toBe('');
    expect(pageErrors).toEqual([]);
  } finally {
    for (const close of cleanup) await close();
  }
}, 30_000);

import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId, type CallStatus, type LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { geminiPeer } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';
import { dataPeer } from './data-peer';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="fake"
api_key="env:OPENAI_API_KEY"
`;

type ProviderFrame = { type?: string };
const rule = 'Ask which delivery address to use.';

function providers(starts: ProviderFrame[]): LiveSocketFactory {
  return {
    open(events) {
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const frame = JSON.parse(raw) as ProviderFrame;
          if (frame.type === 'session.start') {
            starts.push(frame);
            queueMicrotask(() =>
              events.message(JSON.stringify({ type: 'session.started', session: {} })),
            );
          }
          return true;
        },
        close: () => events.closed(),
      };
    },
  };
}

async function currentCall(page: Page) {
  const response = await page.request.get('/v1/call');
  expect(response.ok()).toBe(true);
  return ((await response.json()) as CallStatus).call;
}

async function stageGemini(page: Page) {
  await page.getByRole('combobox', { name: 'Voice provider' }).press('Enter');
  await page.keyboard.press('End');
  await page.getByRole('option', { name: 'Google Gemini Live', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Cancel voice change' }).waitFor();
  await page
    .getByText('Calls need a Google API key with access to this model.', {
      exact: false,
    })
    .waitFor();
}

function simulatedMicrophones() {
  const media = navigator.mediaDevices;
  media.enumerateDevices = () =>
    Promise.resolve(
      ['Built-in microphone', 'Headset microphone'].map((label, index): MediaDeviceInfo => {
        const deviceId = String(index);
        return {
          kind: 'audioinput',
          deviceId,
          groupId: deviceId,
          label,
          toJSON: () => ({ deviceId }),
        };
      }),
    );
  media.getUserMedia = ({ audio } = {}) => {
    const requested = typeof audio === 'object' && audio.deviceId;
    const exact = typeof requested === 'object' && !Array.isArray(requested) && requested.exact;
    const deviceId = typeof exact === 'string' ? exact : '0';
    const context = new AudioContext();
    const stream = context.createMediaStreamDestination().stream;
    const track = stream.getAudioTracks()[0]!;
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      if (context.state !== 'closed') void context.close();
    };
    track.getSettings = () => ({ deviceId, groupId: deviceId });
    document.documentElement.dataset['capturedInput'] = deviceId;
    return Promise.resolve(stream);
  };
}

async function changeMicrophoneDuringCall(owner: Page) {
  await owner.getByRole('button', { name: 'Settings', exact: true }).click();
  await owner.getByRole('menuitem', { name: 'Voice and preferences', exact: true }).click();
  await owner.getByRole('link', { name: 'Device', exact: true }).click();
  const microphone = owner.getByRole('combobox', { name: 'Microphone', exact: true });
  await microphone.click();
  await owner.getByRole('option', { name: 'Headset microphone', exact: true }).click();
  await microphone.filter({ hasText: 'Headset microphone' }).waitFor();
  await owner.getByText('End the call before testing the microphone.', { exact: true }).waitFor();
  expect(await owner.getByRole('meter', { name: 'Input level' }).count()).toBe(0);
  expect(await owner.getByText('Microphone off', { exact: true }).count()).toBe(0);
  await owner.getByRole('button', { name: 'Back to app', exact: true }).click();
}

test('another browser can stage and cancel a voice change without replacing the call or task', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-live-model-'));
  const home = join(cwd, 'home');
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(cwd, { force: true, recursive: true }),
  ];
  try {
    mkdirSync(home);
    writeFileSync(join(home, 'config.toml'), config);
    writeFileSync(join(home, 'AGENTS.md'), rule);
    const starts: ProviderFrame[] = [];
    const gemini = geminiPeer();
    const runtime = startTestRuntime(
      { home, cwd, port: 0 },
      {
        // GPT-Live talks over the socket, Gemini Live creates its interaction over HTTP.
        liveSockets: Object.assign(providers(starts), { http: gemini.factory.http }),
        liveModelGet: (url) =>
          Promise.resolve(
            url.includes('googleapis')
              ? {
                  models: [
                    {
                      name: 'models/gemini-live-1',
                      supportedGenerationMethods: ['bidiGenerateContent'],
                    },
                  ],
                }
              : { data: [{ id: 'gpt-live-1.1' }] },
          ),
      },
    );
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch();
    cleanup.unshift(() => browser.close());
    const owner = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 1280, height: 900 },
    });
    await localMediaPeer(owner);
    await dataPeer(owner);
    const observer = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
    });
    await localMediaPeer(observer);
    owner.setDefaultTimeout(7500);
    observer.setDefaultTimeout(7500);
    await owner.addInitScript(simulatedMicrophones);
    await owner.goto('/');
    await owner.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await owner.getByText('Listening', { exact: true }).waitFor();
    await observer.goto('/settings/models');

    const original = (await currentCall(observer))!;
    const task = {
      id: parseId('task', `task_${'1'.repeat(26)}`),
      sessionId: runtime.store.events(0).at(-1)!.sessionId,
      conversationId: original.conversationId,
      state: 'running' as const,
      data: { agent: 'Report worker', title: 'Summarize sample readings' },
    };
    runtime.store.putRecord(task);
    const currentVoice = observer.getByRole('region', { name: 'Current call' }).filter({
      has: observer.getByRole('heading', { name: 'Current call' }),
    });
    const provider = observer.getByRole('combobox', { name: 'Voice provider' });
    await currentVoice.getByText(/OpenAI GPT-Live.*gpt-live-1.1.*WebRTC/).waitFor();

    await stageGemini(observer);
    await observer.reload();
    await currentVoice.getByText(/OpenAI GPT-Live.*gpt-live-1.1.*WebRTC/).waitFor();
    await observer
      .getByRole('region', { name: 'Next call' })
      .getByRole('combobox', { name: 'Voice provider' })
      .filter({ hasText: 'Google Gemini Live' })
      .waitFor();
    const cancel = observer.getByRole('button', { name: 'Cancel voice change' });
    await cancel.press('Enter');
    await cancel.waitFor({ state: 'hidden' });
    expect(await provider.innerText()).toBe('OpenAI GPT-Live');
    expect(await observer.evaluate(() => document.activeElement?.textContent)).toBe('Current call');

    await stageGemini(observer);
    const limits = observer.getByRole('form', { name: 'Call time limits' });
    await limits.getByRole('spinbutton', { name: 'Maximum call duration (seconds)' }).fill('240');
    await limits.getByRole('button', { name: 'Save call time limits' }).click();
    await limits.getByText('Next call: 240 s · Working folder settings', { exact: true }).waitFor();
    await changeMicrophoneDuringCall(owner);
    await observer.reload();
    await provider.filter({ hasText: 'Google Gemini Live' }).waitFor();
    expect((await currentCall(observer))?.id).toBe(original.id);
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ type: 'session.start', session: { model: 'gpt-live-1.1' } });
    expect(runtime.store.record(task.id)).toEqual(task);
    await observer.getByRole('button', { name: 'End call', exact: true }).click();
    await owner.getByRole('button', { name: 'Start call', exact: true }).click();
    await owner.getByText('Listening', { exact: true }).waitFor();
    await owner.waitForFunction(() => document.documentElement.dataset['capturedInput'] === '1');

    const next = await currentCall(observer);
    expect(next?.id).not.toBe(original.id);
    expect(next?.conversationId).toBe(original.conversationId);
    expect(next?.voice).toEqual({
      adapter: 'gemini-live',
      transport: 'webrtc',
      model: 'gemini-live-1',
    });
    expect(starts).toHaveLength(1);
    const setups = gemini.frames.flatMap(({ setup }) => (setup ? [setup] : []));
    expect(setups).toHaveLength(1);
    expect(setups[0]?.model).toBe('gemini-live-1');
    expect(setups[0]?.system_instruction).toContain(rule);
    // No reasoning setting of the previous provider reaches Gemini.
    expect(setups[0]).not.toHaveProperty('generation_config.thinking_level');
    expect(setups[0]).not.toHaveProperty('generation_config.thinking_config');
    expect(runtime.store.record(task.id)).toEqual(task);
  } finally {
    for (const close of cleanup) await close();
  }
}, 30_000);

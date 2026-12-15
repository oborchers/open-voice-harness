import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId, type CallStatus, type LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const config = `config_version=1
[profile]
prompt="Local browser fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="websocket"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="fake"
api_key="env:OPENAI_API_KEY"
`;

type ProviderFrame = { type?: string; setup?: { model?: string; generationConfig?: object } };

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
          if (frame.setup) {
            starts.push(frame);
            queueMicrotask(() => events.message(JSON.stringify({ setupComplete: {} })));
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
  await page.getByRole('combobox', { name: 'Voice provider' }).click();
  await page.getByRole('option', { name: 'Google Gemini Live' }).click();
  await page.getByRole('button', { name: 'Cancel voice change' }).waitFor();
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
    const starts: ProviderFrame[] = [];
    const runtime = startTestRuntime(
      { home, cwd, port: 0 },
      {
        liveSockets: providers(starts),
        liveModelGet: (url) =>
          Promise.resolve(
            url.includes('googleapis')
              ? {
                  models: [
                    {
                      name: 'models/gemini-4-live',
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
    const owner = await browser.newPage({ baseURL: runtime.url });
    const observer = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
    });
    owner.setDefaultTimeout(7500);
    observer.setDefaultTimeout(7500);
    await owner.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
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
    await currentVoice.getByText(/OpenAI GPT-Live.*gpt-live-1.1.*WebSocket/).waitFor();

    await stageGemini(observer);
    await observer.reload();
    await currentVoice.getByText(/OpenAI GPT-Live.*gpt-live-1.1.*WebSocket/).waitFor();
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
    expect((await currentCall(observer))?.id).toBe(original.id);
    expect(starts).toHaveLength(1);
    expect(runtime.store.record(task.id)).toEqual(task);
    await observer.getByRole('button', { name: 'End call', exact: true }).click();
    await owner.getByRole('button', { name: 'Resume conversation', exact: true }).click();
    await owner.getByText('Listening', { exact: true }).waitFor();

    const next = await currentCall(observer);
    expect(next?.id).not.toBe(original.id);
    expect(next?.conversationId).toBe(original.conversationId);
    expect(next?.voice).toEqual({
      adapter: 'gemini-live',
      transport: 'websocket',
      model: 'gemini-4-live',
    });
    expect(starts).toHaveLength(2);
    expect(starts[1]?.setup?.model).toBe('models/gemini-4-live');
    expect(starts[1]?.setup?.generationConfig).not.toHaveProperty('thinkingConfig');
    expect(runtime.store.record(task.id)).toEqual(task);
  } finally {
    for (const close of cleanup) await close();
  }
}, 30_000);

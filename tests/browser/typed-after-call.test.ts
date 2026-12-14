import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { responsesPeer } from '../integration/responses-peer';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=';
const opening = 'Voice history';
const question = 'Please answer my typed message.';
const answer = 'Answer complete';

function liveSocket(): LiveSocketFactory {
  return {
    open(events) {
      queueMicrotask(() => events.open());
      const emit = (value: object) => events.message(JSON.stringify(value));
      return {
        send(raw) {
          const message = JSON.parse(raw) as { type?: string; setup?: unknown };
          if (message.type === 'session.start') {
            emit({ type: 'session.started', session: {} });
            emit({ type: 'session.input_transcript.delta', delta: opening });
          }
          if (message.setup) {
            emit({ setupComplete: {} });
            queueMicrotask(() =>
              emit({ serverContent: { inputTranscription: { text: opening } } }),
            );
          }
          return true;
        },
        close: () => events.closed(),
      };
    },
  };
}

function fixture(gemini: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-typed-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const voice = gemini
    ? `[profile.live]
adapter = "gemini-live"
[profile.live.adapters.gemini-live]
model = "gemini-4-live"
voice = "Kore"
transport = "websocket"
[profile.dispatcher]
adapter = "openai"
model = "gpt-6-luna"
api_key = "env:OPENAI_API_KEY"`
    : `[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "websocket"
responsesModel = "gpt-6-luna"`;
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Browser fixture"
${voice}
`,
  );
  const peer = responsesPeer();
  const runtime = startTestRuntime(
    { cwd: root, home, port: 0 },
    {
      liveSockets: liveSocket(),
      textModelHttp: (_url, init) => fetch(`${peer.url}/responses`, init),
      liveModelGet: () => Promise.resolve({ data: [], models: [] }),
    },
  );
  return {
    runtime,
    peer,
    close() {
      runtime.close();
      peer.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

async function endCall(page: Page) {
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByRole('log').getByText(opening, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'End conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Resume conversation', exact: true }).waitFor();
}

async function send(page: Page, withImage: boolean) {
  if (withImage)
    await page.locator('input[type=file]').setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
  await page.getByRole('textbox', { name: 'Message' }).fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function expectTurn(page: Page, withImage: boolean) {
  const log = page.getByRole('log');
  if (withImage) await log.getByRole('img', { name: 'photo.png' }).waitFor();
  await log.getByText(question, { exact: true }).waitFor();
  await log.getByText(answer, { exact: true }).waitFor();
  expect(await log.getByText(question, { exact: true }).count()).toBe(1);
  expect(await log.getByText(answer, { exact: true }).count()).toBe(1);
}

for (const provider of ['GPT-Live', 'Gemini Live']) {
  for (const withImage of [true, false]) {
    test(`${provider} shows a typed message ${withImage ? 'with an image' : 'without an image'} and its reply after hangup`, async () => {
      const browser = await chromium.launch();
      const f = fixture(provider === 'Gemini Live');
      const releaseSnapshot = Promise.withResolvers<void>();
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        await page.addInitScript(() => {
          navigator.mediaDevices.getUserMedia = () => {
            const context = new AudioContext();
            return Promise.resolve(context.createMediaStreamDestination().stream);
          };
        });
        await page.goto(f.runtime.url);
        await endCall(page);
        // Keep the existing event stream alive but delay any replacement snapshot.
        const snapshotPath = '**/v1/session';
        await page.route(snapshotPath, async (route) => {
          await releaseSnapshot.promise;
          await route.continue().catch(() => {});
        });
        await send(page, withImage);
        const log = page.getByRole('log');
        await log.getByText(question, { exact: true }).waitFor();
        await log.getByText('Answer', { exact: true }).waitFor();
        f.peer.release();
        await expectTurn(page, withImage);
        expect(f.peer.requests).toHaveLength(1);
        releaseSnapshot.resolve();
        await page.unroute(snapshotPath);
        await page.reload();
        await page.getByRole('button', { name: opening, exact: true }).click();
        await expectTurn(page, withImage);
      } finally {
        releaseSnapshot.resolve();
        await browser.close();
        f.close();
      }
    }, 30_000);
  }
}

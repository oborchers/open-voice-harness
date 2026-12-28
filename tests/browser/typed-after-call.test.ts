import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { geminiPeer } from '../integration/live-tool-helper';
import { responsesPeer } from '../integration/responses-peer';
import { localMediaPeer } from './rtc-peer';
import { dataPeer } from './data-peer';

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
          const message = JSON.parse(raw) as { type?: string };
          if (message.type === 'session.start') {
            emit({ type: 'session.started', session: {} });
            emit({ type: 'session.input_transcript.delta', delta: opening });
          }
          return true;
        },
        close: () => events.closed(),
      };
    },
  };
}

/** Answers as Gemini does: the first word at once, the rest after the release. */
function heldGeminiReply() {
  const held = Promise.withResolvers<void>();
  const requests: string[] = [];
  const chunk = (text: string, finishReason?: string) => {
    const candidate = { content: { role: 'model', parts: [{ text }] }, finishReason };
    return new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [candidate] })}\n\n`);
  };
  const http = (url: unknown) => {
    requests.push(String(url));
    const body = new ReadableStream<Uint8Array>({
      async start(stream) {
        stream.enqueue(chunk('Answer'));
        await held.promise;
        stream.enqueue(chunk(' complete', 'STOP'));
        stream.close();
      },
    });
    return Promise.resolve(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
  };
  return { http, requests, release: () => held.resolve() };
}

function fixture(gemini: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-typed-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const voice = gemini
    ? `[profile.live]
adapter = "gemini-live"
[profile.live.adapters.gemini-live]
model = "gemini-live-1"
voice = "Kore"`
    : `[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"`;
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Browser fixture"
conversation_titles = false
${voice}
`,
  );
  const peer = responsesPeer();
  const geminiText = heldGeminiReply();
  const native = geminiPeer();
  // Held until the page has connected the peer of the first call.
  if (gemini) native.input(opening);
  const runtime = startTestRuntime(
    { cwd: root, home, port: 0 },
    {
      liveSockets: gemini ? native.factory : liveSocket(),
      textModelHttp: gemini
        ? geminiText.http
        : (_url, init) => fetch(`${peer.url}/responses`, init),
      liveModelGet: () => Promise.resolve({ data: [], models: [] }),
    },
  );
  return {
    runtime,
    requests: gemini ? geminiText.requests : peer.requests,
    release: gemini ? geminiText.release : peer.release,
    close() {
      geminiText.release();
      runtime.close();
      peer.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

async function endCall(page: Page) {
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await page.getByRole('log').getByText(opening, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'End call', exact: true }).click();
  await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
}

async function send(page: Page, withImage: boolean) {
  if (withImage) {
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 600;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#779955';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1]!;
    });
    await page.getByLabel('Choose files', { exact: true }).setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
  }
  await page.getByRole('textbox', { name: 'Message' }).fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function expectTurn(page: Page, releaseImage: (() => void) | undefined) {
  const log = page.getByRole('log');
  const message = log.getByText(question, { exact: true });
  const reply = log.getByText(answer, { exact: true });
  await message.waitFor();
  await reply.waitFor();
  let photo;
  if (releaseImage) {
    const image = log.getByRole('img', { name: 'photo.png' });
    await image.waitFor({ state: 'attached' });
    expect(await image.evaluate((img: HTMLImageElement) => img.complete)).toBe(false);
    photo = await image.elementHandle();
    releaseImage();
  }
  // Image decode changes the content height. Check the rendered frame after the viewport follows.
  await page.waitForFunction(
    ({ viewport, message, reply, photo }) => {
      if (photo && (!(photo instanceof HTMLImageElement) || !photo.naturalWidth)) return false;
      const { top, bottom } = viewport.getBoundingClientRect();
      return [message, reply, ...(photo ? [photo] : [])].every((row) => {
        const bounds = row.getBoundingClientRect();
        return bounds.height > 0 && bounds.top >= top && bounds.bottom <= bottom;
      });
    },
    {
      viewport: await log.locator('..').elementHandle(),
      message: await message.elementHandle(),
      reply: await reply.elementHandle(),
      photo,
    },
  );
  expect(await message.count()).toBe(1);
  expect(await reply.count()).toBe(1);
}

for (const provider of ['GPT-Live', 'Gemini Live']) {
  for (const withImage of [true, false]) {
    test(`${provider} shows a typed message ${withImage ? 'with an image' : 'without an image'} and its reply after hangup`, async () => {
      const browser = await chromium.launch();
      const f = fixture(provider === 'Gemini Live');
      const releaseSnapshot = Promise.withResolvers<void>();
      let imageLoad = Promise.withResolvers<void>();
      try {
        const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
        await localMediaPeer(page);
        if (provider === 'Gemini Live') await dataPeer(page);
        page.setDefaultTimeout(5000);
        await page.addInitScript(() => {
          navigator.mediaDevices.getUserMedia = () => {
            const context = new AudioContext();
            return Promise.resolve(context.createMediaStreamDestination().stream);
          };
        });
        await page.goto(f.runtime.url);
        await endCall(page);
        // Opening a tool's details pauses the viewport's usual follow behavior.
        const session = f.runtime.store.events(0).at(-1)!.sessionId;
        f.runtime.store.transcript(session, {
          role: 'agent',
          origin: 'agent',
          hearing: 'received',
          text: 'Tool result',
          toolEvent: {
            kind: 'tool_result',
            state: 'completed',
            tool: 'fixture_read',
            detail: 'Details from the completed tool\n'.repeat(30),
          },
        });
        await page.getByText('Called fixture_read', { exact: true }).click();
        // Keep the existing event stream alive but delay any replacement snapshot.
        const snapshotPath = '**/v1/session';
        await page.route(snapshotPath, async (route) => {
          await releaseSnapshot.promise;
          await route.continue().catch(() => {});
        });
        if (withImage)
          await page.route('**/v1/conversations/*/attachments/*', async (route) => {
            await imageLoad.promise;
            await route.continue().catch(() => {});
          });
        await send(page, withImage);
        const log = page.getByRole('log');
        await log.getByText(question, { exact: true }).waitFor();
        await log.getByText('Answer', { exact: true }).waitFor();
        f.release();
        await expectTurn(page, withImage ? imageLoad.resolve : undefined);
        expect(f.requests).toHaveLength(1);
        releaseSnapshot.resolve();
        await page.unroute(snapshotPath);
        imageLoad = Promise.withResolvers<void>();
        await page.reload();
        await page.getByRole('button', { name: opening, exact: true }).click();
        await expectTurn(page, withImage ? imageLoad.resolve : undefined);
      } finally {
        imageLoad.resolve();
        releaseSnapshot.resolve();
        await browser.close();
        f.close();
      }
    }, 30_000);
  }
}

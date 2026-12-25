import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { statusArgs } from '../fixtures/tool-args';
import { geminiPeer } from '../integration/live-tool-helper';
import { dataPeer } from './data-peer';

const config = `config_version=1
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
[profile.tools]
enabled=["status"]
`;

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    return Promise.resolve(context.createMediaStreamDestination().stream);
  };
}

async function until(done: () => boolean, label: string): Promise<void> {
  for (let tries = 0; tries < 400 && !done(); tries++) await Bun.sleep(10);
  if (!done()) throw new Error(`Timed out waiting for ${label}`);
}

test('a call over the forwarded data channel talks, runs a tool and hangs up', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-forwarded-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const provider = geminiPeer();
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    {
      liveSockets: provider.factory,
      liveModelGet: () => Promise.resolve({ data: [], models: [] }),
    },
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(7500);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await dataPeer(page);
    await page.addInitScript(simulatedMicrophone);
    await page.goto('/');
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await page.getByText('Listening', { exact: true }).waitFor();

    // Binary messages on the provider's own channel reach the server and the conversation.
    provider.input('Which orders are open?');
    await page.getByRole('log').getByText('Which orders are open?', { exact: true }).waitFor();
    const result = provider.result('lookup');
    provider.call({
      id: 'lookup',
      name: 'status',
      args: statusArgs(null),
    });
    expect((await result).is_error).toBe(false);
    provider.answer('Nothing is open.');
    await page.getByRole('log').getByText('Nothing is open.', { exact: true }).waitFor();

    await page.getByRole('button', { name: 'End call', exact: true }).click();
    await until(
      () => provider.frames.some(({ event_type }) => event_type === 'interaction.cancel'),
      'the farewell of the page',
    );
    await page.waitForFunction(
      () => (window as unknown as { providerClosed?: boolean }).providerClosed === true,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);

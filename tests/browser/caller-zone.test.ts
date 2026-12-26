import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeLive } from '@ovh/live';
import type { LiveConnect, ModelTurn } from '@ovh/core/contracts';
import { chromium } from 'playwright';
import { installMicrophone } from '../live/browser-voice';
import { startTestRuntime } from '../fixtures/runtime';

const zone = 'Asia/Tokyo';

test('the web app gives the model the local time of its browser, spoken and typed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-zone-'));
  const connected = Promise.withResolvers<LiveConnect>();
  const asked = Promise.withResolvers<ModelTurn>();
  class Live extends FakeLive {
    override connect(input: LiveConnect) {
      connected.resolve(input);
      super.connect(input);
    }
  }
  const runtime = startTestRuntime(
    { cwd: root, home: join(root, 'home'), port: 0 },
    {
      live: () => new Live(),
      textModel: {
        turn: (input) => {
          asked.resolve(input);
          return Promise.resolve({ text: 'Noted', toolCalls: [], finish: 'stop' as const });
        },
      },
    },
  );
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage({ timezoneId: zone });
    await page.addInitScript(installMicrophone);
    await page.goto(runtime.url);
    await page.getByRole('button', { name: 'Start conversation' }).click();
    const local = `local time of the caller (${zone}, UTC+09:00)`;
    expect((await connected.promise).instructions).toContain(local);

    await page.getByRole('textbox', { name: 'Message' }).fill('What time is it?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect((await asked.promise).summary!.text).toContain(local);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

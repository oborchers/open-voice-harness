import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import type { ConversationSelection } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const code = Array.from({ length: 60 }, (_, line) => `const line${line} = ${line};`).join('\n');
const text = `## Blocks\n\nA long block:\n\n\`\`\`typescript\n${code}\n\`\`\`\n\n1. **Install:**\n\n   \`\`\`bash\n   ls\n   \`\`\`\n`;

for (const engine of [chromium, webkit])
  test(`unfolding a long message moves only the history in ${engine.name()}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-unfold-'));
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nprompt = "Unfold fixture"\n[profile.live]\nadapter = "fake"\n[profile.summary]\nenabled = false\n',
    );
    const runtime = startTestRuntime({ home, cwd: home, port: 0 });
    const token = createToken({ home, cwd: home }, 'report-agent');
    const post = async (path: string, body: object, headers: Record<string, string>) => {
      const response = await fetch(new URL(path, runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as unknown;
    };
    const { conversation } = (await post(
      'v1/conversations',
      {},
      {
        'Idempotency-Key': 'unfold',
      },
    )) as ConversationSelection;
    await post(
      'v1/messages/notify',
      { text, priority: 'silent', sender: 'report-agent' },
      { Authorization: `Bearer ${token}` },
    );
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 664 },
        isMobile: true,
        hasTouch: true,
      });
      page.setDefaultTimeout(7500);
      await page.goto(new URL(`c/${conversation.id}`, runtime.url).href);
      const message = page.locator('[data-session-message]');
      await message.waitFor();
      const place = () =>
        page.evaluate(() => {
          const box = document.querySelector('.workspace-box')!;
          return {
            composer: document.querySelector('textarea')!.getBoundingClientRect().top,
            header: document.querySelector('header')!.getBoundingClientRect().top,
            content: box.scrollHeight - box.clientHeight,
          };
        });
      const before = await place();
      await message.locator(':scope > summary').tap();
      await message.getByText('const line59').waitFor();
      // Two frames, because the browser scrolls after the toggle event.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      expect(await place()).toEqual({ ...before, content: 0 });
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `unfold-${engine.name()}.png`) });
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 40000);

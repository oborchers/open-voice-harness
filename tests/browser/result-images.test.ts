import { afterEach, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { conversationId } from '@ovh/core';
import type { ModelStep } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, httpPeer, put, workspace } from '../integration/mcp-helpers';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

const devices = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const call = (name: string, input: { [key: string]: string | null }): ModelStep => ({
  text: '',
  finish: 'tools',
  toolCalls: [{ id: name, name, input }],
});

/** An invented screen, drawn here so that no real picture enters the repository. */
const demo = `<body style="margin:0;font:16px sans-serif;background:#f4f4f5;padding:24px">
<h2>Demo shop: orders this week</h2>
<div style="display:flex;gap:12px;align-items:flex-end;height:220px">
${[90, 140, 110, 190, 160].map((h) => `<div style="width:72px;height:${h}px;background:#3b6fd4"></div>`).join('')}
</div><p>Fixture data</p></body>`;

for (const device of devices)
  test(`a returned image shows at its result and opens large on ${device.name}`, async () => {
    const browser = await chromium.launch();
    cleanup.push(() => void browser.close());
    const drawing = await browser.newPage({ viewport: { width: 520, height: 340 } });
    await drawing.setContent(demo);
    const data = (await drawing.screenshot()).toString('base64');
    await drawing.close();

    const options = workspace(`[auth]
mode="none"
[profile.approvals]
mode="auto"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`);
    const peer = httpPeer({
      tools: [{ name: 'capture', inputSchema: { type: 'object', additionalProperties: false } }],
      result: { content: [{ type: 'image', data, mimeType: 'image/png' }] },
    });
    put(
      join(options.home, 'mcp.toml'),
      `config_version=1\n[servers.demo]\ntransport="http"\nurl="${peer.url}"\n`,
    );
    const steps = [
      call('mcp_discover', { server: 'demo', query: '' }),
      call('mcp_call', { name: 'demo__capture', arguments: '{}' }),
    ];
    const app = startTestRuntime(options, {
      textModel: {
        turn: () =>
          Promise.resolve(
            steps.shift() ?? { text: 'Here is the screen.', toolCalls: [], finish: 'stop' },
          ),
      },
    });
    cleanup.push(() => app.close());

    const mobile = device.name === 'mobile';
    const page = await browser.newPage({
      viewport: { width: device.width, height: device.height },
      isMobile: mobile,
      hasTouch: mobile,
    });
    page.setDefaultTimeout(7500);
    const session = app.store.conversations.selected(options.cwd)!;
    const sent = await fetch(
      new URL(`/v1/conversations/${conversationId(session)}/messages`, app.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ text: 'Take a screenshot of the demo shop' }),
      },
    );
    expect(sent.status).toBe(200);
    await page.goto(new URL(`/c/${conversationId(session)}`, app.url).href);

    const open = page.getByRole('button', { name: 'Open image.png' });
    await open.waitFor();
    await page.getByText('Here is the screen.').waitFor();
    // The picture stays visible while the call details are folded.
    expect(await page.locator('details[open]').count()).toBe(0);
    const directory = process.env['OVH_SCREENSHOTS'];
    if (directory) mkdirSync(directory, { recursive: true });
    const shot = async (name: string) => {
      if (directory) await page.screenshot({ path: join(directory, `${name}-${device.name}.png`) });
    };
    await shot('conversation');
    await open.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('link', { name: 'Download' }).waitFor();
    await shot('large');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });
    await open.press('Enter');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    // Focus returns to the picture that was opened, a moment after the dialog is gone.
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === 'Open image.png',
    );
    // The closed dialog gives its history entry back a moment later, which would abort a reload.
    await page.waitForFunction(() => !(history.state as { layer?: number } | null)?.layer);
    // A reload reads the picture back from the server.
    await page.reload();
    await open.waitFor();
  }, 30000);

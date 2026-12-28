import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';

/** Chromium headless uses ClipboardNonBacked, not the person's native pasteboard. */
async function clipboard(page: Page, text: string, image = false) {
  await page.evaluate(
    async ({ text, image }) => {
      const formats: Record<string, Blob> = {
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob(['<p>First line only</p>'], { type: 'text/html' }),
      };
      if (image) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 2;
        formats['image/png'] = await new Promise<Blob>((resolve) =>
          canvas.toBlob((blob) => resolve(blob!), 'image/png'),
        );
      }
      await navigator.clipboard.write([new ClipboardItem(formats)]);
    },
    { text, image },
  );
}

test('native paste keeps multiline text, selection, undo and images; an oversized draft survives refusal', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-paste-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    'config_version=1\n[profile.attachments]\nmaxBytes=150000\n',
  );
  const runtime = startTestRuntime(
    { cwd, home, port: 0 },
    {
      textModel: {
        turn: () => Promise.resolve({ text: 'Received', toolCalls: [], finish: 'stop' }),
      },
    },
  );
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL: runtime.url,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.goto('/');
    const text =
      Array.from({ length: 15 }, (_, i) => `Invented message ${i + 1}`).join('\n') + '\n';
    await clipboard(page, text);
    // Same browser data in a bare textarea, with deliberately shorter HTML alongside it.
    const bare = await context.newPage();
    await bare.goto(runtime.url);
    await bare.setContent('<textarea aria-label="Bare"></textarea>');
    await bare.getByRole('textbox').focus();
    await bare.keyboard.press('ControlOrMeta+V');
    expect(await bare.getByRole('textbox').inputValue()).toBe(text);
    await bare.close();

    const field = page.getByRole('textbox', { name: 'Message' });
    await field.fill('Before replace After');
    await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(7, 14));
    await page.keyboard.press('ControlOrMeta+V');
    expect(await field.inputValue()).toBe(`Before ${text} After`);
    await page.keyboard.press('ControlOrMeta+Z');
    expect(await field.inputValue()).toBe('Before replace After');

    await field.fill('');
    await clipboard(page, text, true);
    await field.focus();
    await page.keyboard.press('ControlOrMeta+V');
    expect(await field.inputValue()).toBe(text);
    await page.getByLabel('Attachments', { exact: true }).getByRole('img').waitFor();
    expect(await page.getByRole('log').count()).toBe(0);
    const accepted = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/messages'),
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const response = await accepted;
    expect(response.ok()).toBe(true);
    const sent = response.request().postDataJSON() as { text: string; attachments: string[] };
    expect(sent.text).toBe(text);
    expect(sent.attachments).toHaveLength(1);
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '');

    // Model iOS WebKit's first-item native insertion and its later multi-item read.
    // This verifies our DOM integration, not the native iOS pasteboard transport.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'iPhone AppleWebKit/605.1.15 Mobile Safari/604.1',
      });
      let release: (items: ClipboardItem[]) => void;
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: () => new Promise<ClipboardItem[]>((resolve) => (release = resolve)),
      });
      Object.assign(window, {
        finishClipboardRead: () =>
          release(
            ['First\r\n', 'Second\n', 'Third\n'].map<ClipboardItem>((text) => ({
              types: ['text/plain'],
              presentationStyle: 'unspecified',
              getType: () => Promise.resolve(new Blob([text], { type: 'text/plain' })),
            })),
          ),
      });
    });
    await clipboard(page, 'First\n');
    await field.focus();
    await page.keyboard.press('ControlOrMeta+V');
    expect(await field.inputValue()).toBe('First\n');
    await page.evaluate(() =>
      (window as unknown as { finishClipboardRead(): void }).finishClipboardRead(),
    );
    await page.waitForFunction(
      () => document.querySelector('textarea')?.value === 'First\nSecond\nThird\n',
    );
    expect(await field.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(19);
    await page.evaluate(() => {
      Reflect.deleteProperty(navigator, 'userAgent');
      Reflect.deleteProperty(navigator.clipboard, 'read');
    });

    // The real ingress byte limit is max(150000, profile.attachments.maxBytes), not 100000 chars.
    const long = 'Invented oversized text\n'.repeat(7000);
    await field.fill('');
    await clipboard(page, long);
    await field.focus();
    await page.keyboard.press('ControlOrMeta+V');
    expect(await field.inputValue()).toBe(long);
    const rejected = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/messages'),
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect((await rejected).status()).toBe(400);
    await page
      .getByRole('alert')
      .getByText('Not sent. Request exceeds profile byte limit')
      .waitFor();
    expect(await field.inputValue()).toBe(long);
    await page.reload();
    expect(await field.inputValue()).toBe(long);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 30000);

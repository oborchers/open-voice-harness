import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
import type { JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';

export const screenshots = process.env['OVH_SCREENSHOT_DIR'];
export const layouts = [
  { device: 'phone', width: 390, height: 844 },
  { device: 'desktop', width: 1440, height: 900 },
] as const;
export type Layout = (typeof layouts)[number];

export const last = 'Write to us by Friday.';
export const text = [
  '**The park gets shade.**',
  ...Array.from({ length: 30 }, (_, row) => `Row ${row + 1}: two people dig, one waters.`),
  last,
].join('\n\n');

export function fixture(home: string, wording = text) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Shown text fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
[profile.summary]
enabled = false
`,
  );
  const gpt = provider();
  const runtime = startTestRuntime({ home, cwd: home, port: 0 }, { liveSockets: gpt.factory });
  const none = { id: null, title: null, text: null, edits: null, revision: null };
  const use = async (id: string, fields: Record<string, JsonValue>) => {
    const output = gpt.result(id);
    gpt.call(id, 'artifact', { ...none, result_id: null, offset: null, ...fields });
    await output;
  };
  const show = (id: string) => use(id, { action: 'open', title: 'Park trees', text: wording });
  const token = createToken({ home, cwd: home }, 'content-agent');
  /** What another agent does with its own credential. */
  const send = (path: string, method: string, body: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  return { runtime, gpt, show, use, send };
}

export async function visit(
  browser: Browser,
  url: string,
  { width, height }: { width: number; height: number },
  colorScheme: 'light' | 'dark' = 'light',
) {
  const phone = width < 600;
  const page = await browser.newPage({
    colorScheme,
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await localMediaPeer(page);
  await page.addInitScript(() => {
    // WebKit drops a property set on `navigator.mediaDevices` itself.
    MediaDevices.prototype.getUserMedia = () =>
      Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  });
  await page.goto(url);
  return page;
}

/** A key of the head, or on a phone the same action in the menu of the text or file. */
export async function headKey(page: Page, panel: Locator, name: string) {
  const key = panel.getByRole('button', { name, exact: true });
  if (await key.count()) return key;
  await panel.getByRole('button', { name: /^(Text|File) options$/ }).click();
  return page.getByRole('menuitem', { name, exact: true });
}

/** The call key that takes a tap: what a text covers on a phone is inert, with its keys. */
export const liveKey = (page: Page, name: string) =>
  page.locator(`button[aria-label="${name}"]:not([inert] *)`);

export const panelOf = (page: Page) => page.getByRole('region', { name: 'Park trees' });
export const gone = (panel: Locator) => panel.waitFor({ state: 'detached' });

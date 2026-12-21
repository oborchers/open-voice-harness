import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { Call } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { chromium } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

/** Record when Web Audio starts and stops which sound asset. */
function observeSounds() {
  const paths = new WeakMap<ArrayBuffer | AudioBuffer, string>();
  const sounds: string[] = [];
  Object.assign(window, { testSounds: sounds });
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const bytes = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function () {
    const data = await bytes.call(this);
    paths.set(data, this.url);
    return data;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const decode = AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData = async function (data) {
    const path = paths.get(data);
    const buffer = await decode.call(this, data);
    if (path) paths.set(buffer, path);
    return buffer;
  };
  const name = (node: AudioBufferSourceNode) => {
    const path = node.buffer && paths.get(node.buffer);
    return path ? new URL(path).pathname.split('/').at(-1)! : undefined;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    start.call(this, when, offset, duration);
    if (name(this)) sounds.push(`start ${name(this)}`);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (when) {
    stop.call(this, when);
    if (name(this)) sounds.push(`stop ${name(this)}`);
  };
}

test('a running tool call makes the working tone audible and its result cuts it', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-working-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const live = new FakeLive();
  const runtime = startTestRuntime({ home, cwd, port: 0 }, { live: () => live });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: runtime.url });
    page.setDefaultTimeout(7500);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await page.addInitScript(observeSounds);
    await page.goto('/');
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await page.getByText('Listening', { exact: true }).waitFor();
    const session = runtime.store.events(0).find(({ type }) => type === 'call.started')!.sessionId;
    const call: Call = {
      id: parseId('call', 'call_00000000000000000000000001'),
      sessionId: session,
      state: 'running',
      data: {
        scope: 'live:test',
        providerCallId: 'once',
        providerGen: 1,
        name: 'mcp_call',
        input: {},
        startedAt: new Date().toISOString(),
      },
    };
    const sounds = () =>
      page.evaluate(() => (window as unknown as { testSounds: string[] }).testSounds);
    expect(await sounds()).not.toContain('start working.wav');
    runtime.store.putRecord(call);
    await page.waitForFunction(() =>
      (window as unknown as { testSounds: string[] }).testSounds.includes('start working.wav'),
    );
    runtime.store.putRecord({ ...call, state: 'succeeded' });
    await page.waitForFunction(() =>
      (window as unknown as { testSounds: string[] }).testSounds.includes('stop working.wav'),
    );
    // Longer than the first gap. A tone that survived its work would sound again.
    await page.waitForTimeout(5500);
    expect((await sounds()).filter((sound) => sound === 'start working.wav')).toHaveLength(1);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);

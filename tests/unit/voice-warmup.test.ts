import { afterAll, expect, spyOn, test } from 'bun:test';
import { registerDom, unregisterDom } from './web-dom';
import { deferVoiceWarmup } from '../../apps/web/platform/voice-warmup';
import { assetURL, audioAsset } from '../../apps/web/platform/assets';

afterAll(unregisterDom);

function fixture(ready: boolean, idle: boolean) {
  registerDom();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const timers: (() => void)[] = [];
  const idles: IdleRequestCallback[] = [];
  const page = document;
  const view = page.defaultView!;
  const state = Object.getOwnPropertyDescriptor(page, 'readyState');
  Object.defineProperty(page, 'readyState', {
    configurable: true,
    value: ready ? 'complete' : 'loading',
  });
  const frame = spyOn(view, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  const cancelFrame = spyOn(view, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  const timer = spyOn(view, 'setTimeout').mockImplementation(((callback: () => void) =>
    timers.push(callback)) as typeof view.setTimeout);
  const previous = Object.getOwnPropertyDescriptor(view, 'requestIdleCallback');
  Object.defineProperty(view, 'requestIdleCallback', {
    configurable: true,
    value: idle ? (callback: IdleRequestCallback) => idles.push(callback) : undefined,
  });
  Object.defineProperty(view, 'cancelIdleCallback', { configurable: true, value: () => {} });
  return {
    page,
    view,
    paint() {
      for (let i = 0; i < 2; i++) {
        const [id, callback] = frames.entries().next().value!;
        frames.delete(id);
        callback(i);
      }
    },
    timer() {
      timers.shift()!();
    },
    idle() {
      idles.shift()!({ didTimeout: false, timeRemaining: () => 10 });
    },
    restore() {
      if (state) Object.defineProperty(page, 'readyState', state);
      else Reflect.deleteProperty(page, 'readyState');
      frame.mockRestore();
      cancelFrame.mockRestore();
      timer.mockRestore();
      if (previous) Object.defineProperty(view, 'requestIdleCallback', previous);
      else Reflect.deleteProperty(view, 'requestIdleCallback');
      page.body.replaceChildren();
    },
  };
}

test('voice warmup waits for load, two paints, the grace period and idle, and can be cancelled', () => {
  const f = fixture(false, true);
  let warmed = 0;
  let cancel = deferVoiceWarmup(() => warmed++, f.page);
  try {
    expect(warmed).toBe(0);
    f.view.dispatchEvent(new Event('load'));
    f.paint();
    expect(warmed).toBe(0);
    f.timer();
    expect(warmed).toBe(0);
    f.idle();
    expect(warmed).toBe(1);
    cancel();
    cancel = deferVoiceWarmup(() => warmed++, f.page);
    f.view.dispatchEvent(new Event('load'));
    f.paint();
    f.timer();
    cancel();
    f.idle();
    expect(warmed).toBe(1);
  } finally {
    cancel();
    f.restore();
  }
});

test('call focus and hover start downloads early, unrelated controls do not, and idle is optional', () => {
  const f = fixture(true, false);
  let warmed = 0;
  const cancel = deferVoiceWarmup(() => warmed++, f.page);
  try {
    f.page.dispatchEvent(new Event('focusin'));
    const button = f.page.createElement('button');
    button.textContent = 'Settings';
    f.page.body.append(button);
    button.dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(warmed).toBe(0);
    button.setAttribute('aria-label', 'Start call');
    button.dispatchEvent(new Event('focusin', { bubbles: true }));
    button.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(warmed).toBe(1);
    const cancelDeferred = deferVoiceWarmup(() => warmed++, f.page);
    f.paint();
    f.timer();
    expect(warmed).toBe(2);
    cancelDeferred();
    button.removeAttribute('aria-label');
    button.textContent = 'Resume conversation';
    const cancelHover = deferVoiceWarmup(() => warmed++, f.page);
    button.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(warmed).toBe(3);
    cancelHover();
  } finally {
    cancel();
    f.restore();
  }
});

test('stock asset helpers preserve custom URLs and report missing audio', async () => {
  expect(assetURL('/earcons/custom/fixture.wav')).toBe('/earcons/custom/fixture.wav');
  expect(assetURL('/worklet.js')).toBe('/worklet.js');
  Object.assign(globalThis, { OVH_ASSET_BASE: '/assets/content-hash' });
  try {
    expect(assetURL('/worklet.js')).toBe('/assets/content-hash/worklet.js');
    expect(assetURL('/ort/')).toBe('/assets/content-hash/ort/');
    expect(assetURL('/earcons/ready.wav')).toBe('/assets/content-hash/earcons/ready.wav');
    expect(assetURL('/earcons/custom/fixture.wav')).toBe('/earcons/custom/fixture.wav');
  } finally {
    Reflect.deleteProperty(globalThis, 'OVH_ASSET_BASE');
  }
  const fetcher = spyOn(globalThis, 'fetch');
  try {
    fetcher.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    expect(new Uint8Array(await audioAsset('/earcons/ready.wav'))).toEqual(new Uint8Array([1, 2]));
    fetcher.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(audioAsset('/earcons/ready.wav')).rejects.toThrow('Audio asset unavailable');
  } finally {
    fetcher.mockRestore();
  }
});

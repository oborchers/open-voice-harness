import { expect, test } from 'bun:test';
import { chromium } from 'playwright';

test('the hearing-test worklet captures a live browser audio track', async () => {
  const built = await Bun.build({
    entrypoints: ['apps/web/platform/hearing-capture.ts'],
    target: 'browser',
  });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      switch (new URL(request.url).pathname) {
        case '/worklet.js':
          return new Response(Bun.file('dist/web/worklet.js'));
        case '/tap.js':
          return new Response(built.outputs[0]);
        default:
          return new Response('<!DOCTYPE html>', { headers: { 'Content-Type': 'text/html' } });
      }
    },
  });
  const browser = await chromium.launch({ timeout: 5000 });
  try {
    const page = await browser.newPage();
    await page.goto(server.url.href);
    const sample = await page.evaluate(async () => {
      const context = new AudioContext({ sampleRate: 24000 });
      const track = context.createMediaStreamDestination();
      const constant = context.createConstantSource();
      constant.offset.value = 0.25;
      constant.connect(track);
      const source = context.createMediaStreamSource(track.stream);
      await context.audioWorklet.addModule('/worklet.js');
      const moduleUrl = new URL('/tap.js', location.href).href;
      const { rtcHearingTap } = (await import(
        moduleUrl
      )) as typeof import('../../apps/web/platform/hearing-capture');
      let dispose: (() => void) | undefined;
      try {
        return await new Promise<number>((resolve) => {
          dispose = rtcHearingTap(context, source, ({ pcm }) => {
            const value = new DataView(pcm.buffer).getInt16(0, true);
            if (value) resolve(value);
          });
          constant.start();
          void context.resume();
        });
      } finally {
        dispose?.();
        track.stream.getTracks().forEach((item) => item.stop());
        await context.close();
      }
    });
    expect(sample).toBe(8192);
  } finally {
    await browser.close();
    await server.stop(true);
  }
}, 10000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { BrowserDiagnostic, Event as SessionEvent } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

type Probe = {
  contexts: AudioContext[];
  microphone: MediaStream;
  ending: boolean;
  interruptTone: boolean;
  events: { kind: string; time: number }[];
};
function observedAudio() {
  const contexts: AudioContext[] = [];
  const probe = { contexts, ending: false, interruptTone: false, events: [] } as unknown as Probe;
  const record = (kind: string) => {
    if (probe.ending) probe.events.push({ kind, time: performance.now() });
  };
  Object.assign(window, { diagnosticProbe: probe });
  const NativeContext = window.AudioContext;
  window.AudioContext = class extends NativeContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      contexts.push(this);
    }
    override createBufferSource() {
      const source = super.createBufferSource();
      const start = source.start.bind(source);
      source.addEventListener('ended', () => record('ended'));
      source.start = (...args) => {
        record('start');
        start(...args);
        if (probe.ending && probe.interruptTone) void this.suspend();
      };
      return source;
    }
    override close() {
      record('context-close');
      return super.close();
    }
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const closeSocket = WebSocket.prototype.close;
  WebSocket.prototype.close = function (...args) {
    record('socket-close');
    closeSocket.apply(this, args);
  };
  navigator.mediaDevices.getUserMedia = () => {
    const stream = new NativeContext().createMediaStreamDestination().stream;
    for (const track of stream.getTracks()) {
      const stop = track.stop.bind(track);
      track.stop = () => {
        record('track-stop');
        stop();
      };
    }
    probe.microphone = stream;
    return Promise.resolve(stream);
  };
}
function observation(event: SessionEvent): Partial<BrowserDiagnostic> {
  return event.data as Partial<BrowserDiagnostic>;
}
function waitForEvent(
  runtime: ReturnType<typeof startTestRuntime>,
  kind: string,
  matches: (event: SessionEvent) => boolean = () => true,
  description = kind,
): Promise<SessionEvent> {
  const existing = runtime.store
    .events(0)
    .find((event) => event.type === `browser.${kind}` && matches(event));
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const stop = runtime.store.subscribe((event) => {
      if (event.type !== `browser.${kind}` || !matches(event)) return;
      clearTimeout(timer);
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      const observed = runtime.store
        .events(0)
        .filter((event) => event.type === `browser.${kind}`)
        .slice(-16)
        .map(observation);
      reject(
        new Error(
          `Missing browser.${kind} (${description}); observed: ${JSON.stringify(observed)}`,
        ),
      );
    }, 7500);
  });
}

test('offline recovery, cached pages, real unload and hangup leave browser timestamps in session events', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-client-diagnostics-'));
  const runtime = startTestRuntime({ cwd, home: cwd, port: 0 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL: runtime.url,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await page.addInitScript(observedAudio);
    await page.goto('/');
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    const dock = page.getByRole('region', { name: 'Current call' });
    await dock.getByText('Listening', { exact: true }).waitFor();
    const initial = await waitForEvent(
      runtime,
      'audio_context',
      (event) => observation(event).audioState === 'running',
    );
    await page.context().setOffline(true);
    await dock.getByText('Restoring connection', { exact: true }).waitFor();
    // These reports must wait in the browser because the HTTP path is offline too.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(
      runtime.store.events(0).filter((event) => event.type === 'browser.offline'),
    ).toHaveLength(0);
    await page.context().setOffline(false);
    await dock.getByText('Listening', { exact: true }).waitFor();
    const offline = await waitForEvent(runtime, 'offline');
    const cached = await waitForEvent(
      runtime,
      'pagehide',
      (event) => observation(event).persisted === true,
    );
    await waitForEvent(runtime, 'pageshow', (event) => observation(event).persisted === true);
    await waitForEvent(runtime, 'online');
    await waitForEvent(runtime, 'reconnect', (event) => observation(event).reason === 'offline');
    expect(Date.parse(observation(offline).at!)).toBeLessThanOrEqual(Date.parse(offline.time));
    expect(cached.sessionId).toBe(initial.sessionId);
    // A real reload destroys the page. Only the unload transport can report this event.
    await page.reload();
    await waitForEvent(runtime, 'pagehide', (event) => observation(event).persisted === false);
    // iPhone reload recovery deliberately waits for a new audio gesture.
    await dock.getByRole('button', { name: 'Resume audio', exact: true }).tap();
    await dock.getByText('Listening', { exact: true }).waitFor();
    await page.evaluate(() => {
      const track = (
        window as unknown as { diagnosticProbe: Probe }
      ).diagnosticProbe.microphone.getAudioTracks()[0]!;
      Object.defineProperty(track, 'muted', { configurable: true, value: true });
      track.dispatchEvent(new Event('mute'));
    });
    await waitForEvent(runtime, 'microphone', (event) => observation(event).muted === true);
    await dock.getByRole('button', { name: 'End call', exact: true }).click();
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    await waitForEvent(runtime, 'earcon', (event) => {
      const data = observation(event);
      return data.name === 'ended' && data.outcome === 'ended';
    });
    await waitForEvent(
      runtime,
      'audio_context',
      (event) => observation(event).audioState === 'closed',
    );
    const events = runtime.store.events(0).filter((event) => event.type.startsWith('browser.'));
    expect(
      events.every(
        (event) => event.sessionId === initial.sessionId && event.source === 'diagnostic',
      ),
    ).toBe(true);
    expect(events.every((event) => Number.isFinite(Date.parse(observation(event).at!)))).toBe(true);
    expect(events.every((event) => !('text' in observation(event)))).toBe(true);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 35_000);

test('a suspended browser context records why the hangup earcon was skipped when resume fails', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-suspended-diagnostics-'));
  const runtime = startTestRuntime({ cwd, home: cwd, port: 0 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: runtime.url });
    await page.addInitScript(observedAudio);
    await page.goto('/');
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    const dock = page.getByRole('region', { name: 'Current call' });
    await dock.getByText('Listening', { exact: true }).waitFor();
    await page.evaluate(async () => {
      const context = (window as unknown as { diagnosticProbe: Probe }).diagnosticProbe
        .contexts[0]!;
      await context.suspend();
      context.resume = () => Promise.reject(new Error('Audio cannot resume'));
    });
    await waitForEvent(
      runtime,
      'audio_context',
      (event) => observation(event).audioState === 'suspended',
    );
    await dock.getByRole('button', { name: 'End call', exact: true }).click();
    const skipped = await waitForEvent(runtime, 'earcon', (event) => {
      const data = observation(event);
      return data.name === 'ended' && data.outcome === 'skipped';
    });
    expect(observation(skipped)).toMatchObject({
      reason: 'context_not_running',
      audioState: 'suspended',
    });
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 25_000);

for (const mode of ['resume', 'timeout', 'buffer_missing'] as const) {
  test(`hangup preserves local audio resources and reports ${mode}`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ovh-hangup-diagnostics-'));
    const runtime = startTestRuntime({ cwd, home: cwd, port: 0 });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ baseURL: runtime.url });
      await page.addInitScript(observedAudio);
      if (mode === 'buffer_missing') {
        // A missing unrelated ready cue must not block the hangup diagnostic test.
        await page.route('**/earcons/ready.wav', (route) => route.abort());
        await page.route('**/earcons/ended.wav', (route) => route.abort());
      }
      await page.goto('/');
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      const dock = page.getByRole('region', { name: 'Current call' });
      await dock.getByText('Listening', { exact: true }).waitFor();
      await waitForEvent(
        runtime,
        'earcon',
        (event) =>
          observation(event).name === 'ended' &&
          observation(event).outcome === (mode === 'buffer_missing' ? 'load_failed' : 'loaded'),
        'hangup asset load',
      );
      const ready = await waitForEvent(
        runtime,
        'earcon',
        (event) =>
          observation(event).name === 'ready' &&
          ['ended', 'skipped'].includes(observation(event).outcome ?? ''),
        'ready tone settled before hangup',
      );
      if (mode === 'buffer_missing') expect(observation(ready).outcome).toBe('skipped');
      await page.evaluate(async (mode) => {
        const probe = (window as unknown as { diagnosticProbe: Probe }).diagnosticProbe;
        if (mode === 'resume') await probe.contexts[0]!.suspend();
        probe.interruptTone = mode === 'timeout';
        probe.ending = true;
      }, mode);
      await dock.getByRole('button', { name: 'End call', exact: true }).click();
      if (mode === 'timeout') {
        await waitForEvent(
          runtime,
          'earcon',
          (event) =>
            observation(event).name === 'ended' && observation(event).outcome === 'started',
        );
        expect(runtime.store.events(0).some((event) => event.type === 'voice.finished')).toBe(true);
        expect(
          await page.evaluate(
            () =>
              (
                window as unknown as { diagnosticProbe: Probe }
              ).diagnosticProbe.microphone.getAudioTracks()[0]!.readyState,
          ),
        ).toBe('live');
        expect(
          await page.evaluate(
            () =>
              (
                window as unknown as { diagnosticProbe: Probe }
              ).diagnosticProbe.microphone.getAudioTracks()[0]!.enabled,
          ),
        ).toBe(false);
      }
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      const outcome =
        mode === 'buffer_missing' ? 'skipped' : mode === 'timeout' ? 'timed_out' : 'ended';
      const diagnostic = await waitForEvent(
        runtime,
        'earcon',
        (event) => observation(event).name === 'ended' && observation(event).outcome === outcome,
      );
      if (mode === 'buffer_missing') expect(observation(diagnostic).reason).toBe('buffer_missing');
      await page.waitForFunction(() =>
        (window as unknown as { diagnosticProbe: Probe }).diagnosticProbe.events.some(
          (event) => event.kind === 'context-close',
        ),
      );
      const events = await page.evaluate(
        () => (window as unknown as { diagnosticProbe: Probe }).diagnosticProbe.events,
      );
      const kinds = events.map((event) => event.kind);
      expect(kinds).toContain('track-stop');
      expect(kinds.indexOf('context-close')).toBeGreaterThan(kinds.indexOf('track-stop'));
      if (mode === 'buffer_missing') expect(kinds).not.toContain('start');
      else {
        expect(kinds.indexOf('track-stop')).toBeGreaterThan(kinds.indexOf('start'));
        expect(kinds.indexOf('socket-close')).toBeGreaterThan(kinds.indexOf('start'));
        if (mode === 'resume')
          expect(kinds.indexOf('track-stop')).toBeGreaterThan(kinds.indexOf('ended'));
        else
          expect(
            events.find((event) => event.kind === 'track-stop')!.time - events[0]!.time,
          ).toBeGreaterThan(500);
      }
    } finally {
      await browser.close();
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    }
  }, 25_000);
}

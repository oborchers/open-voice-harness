import type { AudioControl } from '@ovh/core/contracts';
import type { DeviceState } from '../../apps/web/client/ports';
import { RtcMedia } from '../../apps/web/platform/rtc';
import { rtcMeter } from '../../apps/web/platform/rtc-meter';
import { rtcSilence } from '../../apps/web/platform/rtc-silence';
const report = document.querySelector('pre')!;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function run() {
  const context = new AudioContext();
  const mic = context.createMediaStreamDestination();
  let peer!: RTCPeerConnection;
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  const errors: string[] = [];
  const media = new RtcMedia(
    {
      type: 'welcome',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      transport: 'webrtc',
      detector: { implementation: 'manual' },
      player: {},
      earcons: false,
      strings: {},
    },
    {
      control: (c) => controls.push(c),
      state: (s) => states.push(s),
      audio() {},
      speech() {},
      error() {
        errors.push('device error');
      },
    },
    {
      peer: () => (peer = new RTCPeerConnection()),
      audio: () => document.createElement('audio'),
      meter: (stream) => rtcMeter(context, stream),
      silence: () => rtcSilence(context, document.createElement('audio')),
      stream: (t) => new MediaStream([t]),
      scheduler: {
        after(ms, work) {
          const t = setTimeout(work, ms);
          return () => clearTimeout(t);
        },
      },
      now: () => performance.now(),
    },
  );
  const deadlineTimer = setTimeout(() => media.closePeer(), 25000);
  try {
    await context.resume();
    const sdp = await media.offer(mic.stream);
    if (!sdp) throw new Error('Offer cancelled');
    const response = await fetch('/offer', { method: 'POST', body: sdp });
    if (!response.ok) throw new Error('provider creation failed');
    await media.answer(await response.text());
    const deadline = performance.now() + 8000;
    while (peer.connectionState !== 'connected' && performance.now() < deadline) await wait(100);
    if (peer.connectionState !== 'connected') throw new Error('media not connected');
    await wait(1000);
    await fetch('/drop', { method: 'POST' });
    media.closePeer();
    await wait(500);
    const closure = await fetch('/finish', { method: 'POST' }).then((r): Promise<unknown> =>
      r.json(),
    );
    report.textContent = JSON.stringify({
      outcome: 'observed',
      closure,
      controls,
      states: states.slice(-1),
      errors,
    });
  } catch (error) {
    media.closePeer();
    const closure = await fetch('/finish', { method: 'POST' })
      .then((r): Promise<unknown> => r.json())
      .catch(() => null);
    report.textContent = JSON.stringify({
      outcome: 'failed',
      error: String(error),
      closure,
      errors,
    });
  } finally {
    clearTimeout(deadlineTimer);
    media.closePeer();
    mic.stream.getTracks().forEach((t) => t.stop());
    await context.close();
  }
}
document.querySelector('button')!.addEventListener(
  'click',
  () => {
    void run();
  },
  { once: true },
);

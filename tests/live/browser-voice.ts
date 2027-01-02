/** A headless browser supplies the WebRTC media of a paid probe. Its microphone plays a recording. */
import type { Page } from 'playwright';
import { chromium } from '../browser/engines';

type ProbeWindow = typeof window & {
  microphone: MediaStream;
  speak(samples: number[]): Promise<void>;
  peer?: RTCPeerConnection;
  peers: RTCPeerConnection[];
};

/** Digital silence adds nothing; a spoken word adds far more than this. */
const audibleEnergy = 0.001;

/**
 * Runs inside the page: the microphone is silent until `speak` plays 24 kHz mono samples. Like a
 * real one it keeps delivering silence. GPT-Live's session time runs only while input audio arrives,
 * and Chromium sends no packet for a destination that nothing plays into, nor for a silent 24 kHz
 * one.
 */
export function installMicrophone() {
  const context = new AudioContext({ sampleRate: 48000 });
  const destination = context.createMediaStreamDestination();
  const silence = context.createBufferSource();
  silence.buffer = context.createBuffer(1, 48000, 48000);
  silence.loop = true;
  silence.connect(destination);
  silence.start();
  const view = window as ProbeWindow;
  view.microphone = destination.stream;
  view.speak = async (samples) => {
    await context.resume();
    const buffer = context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    samples.forEach((sample, index) => (channel[index] = sample / 32768));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    const played = new Promise<void>((ended) => (source.onended = () => ended()));
    source.start();
    await played;
  };
  const Peer = window.RTCPeerConnection;
  view.peers = [];
  window.RTCPeerConnection = class extends Peer {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      view.peers.push(this);
    }
  };
  if (navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async () => {
      await context.resume();
      return destination.stream;
    };
}

/** Runs inside the page: the audio energy all peers have received so far. */
async function receivedEnergy() {
  let energy = 0;
  for (const peer of (window as ProbeWindow).peers)
    (await peer.getStats()).forEach(
      (stats: { type: string; kind?: string; totalAudioEnergy?: number }) => {
        if (stats.type === 'inbound-rtp' && stats.kind === 'audio')
          energy += stats.totalAudioEnergy ?? 0;
      },
    );
  return energy;
}

/** Runs inside the page: a bare peer for a probe that drives the adapter without the web app. */
async function createOffer() {
  const view = window as ProbeWindow;
  const peer = new RTCPeerConnection();
  view.peer = peer;
  for (const track of view.microphone.getTracks()) peer.addTrack(track, view.microphone);
  peer.createDataChannel('oai-events');
  await peer.setLocalDescription(await peer.createOffer());
  if (peer.iceGatheringState !== 'complete')
    await new Promise<void>((ready) => {
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') ready();
      };
    });
  return peer.localDescription!.sdp;
}

/** Runs inside the page: the media of all peers ends at once, as when the network goes. */
function closePeers() {
  for (const peer of (window as ProbeWindow).peers) peer.close();
}

/**
 * With the canvas preview on, a fresh start opens the card, which lies over the start page. Its
 * key has another name, and the one underneath cannot be pressed.
 */
async function startCall(page: Page): Promise<void> {
  const preview = await page.evaluate(async () => {
    const response = await fetch('/v1/settings/canvas');
    return ((await response.json()) as { enabled?: boolean }).enabled === true;
  });
  if (preview) await page.waitForURL('**/canvas');
  const name = preview ? 'Start call' : 'Start conversation';
  await page.getByRole('button', { name, exact: true }).click();
}

/** With a `url` the page opens the web app there and starts a conversation. */
export async function browserVoice(
  samples: Int16Array,
  url?: string,
  prepare?: (page: Page) => Promise<void>,
  timezoneId?: string,
) {
  // On SIGTERM and SIGHUP Playwright would only close its browser and let the probe go on, so every
  // further run would still be paid and could record nothing. The signal ends the probe instead.
  const browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required'],
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  const open = async () => {
    const page = await browser.newPage(timezoneId ? { timezoneId } : {});
    if (url) {
      await page.addInitScript(installMicrophone);
      await prepare?.(page);
      await page.goto(url);
      await startCall(page);
    } else await page.evaluate(installMicrophone);
    return page;
  };
  const page = await open().catch(async (error: unknown) => {
    await browser.close();
    throw error;
  });
  const received = () => page.evaluate(receivedEnergy);
  return {
    page,
    received,
    /** Resolves once audible provider audio arrived beyond the energy read before. */
    audible: async (after = 0) => {
      while ((await received()) <= after + audibleEnergy) await page.waitForTimeout(100);
    },
    /** Resolves when the recording has been played into the microphone completely. */
    speak: (recording = samples) =>
      page.evaluate((pcm) => (window as ProbeWindow).speak(pcm), Array.from(recording)),
    offer: () => page.evaluate(createOffer),
    answer: (sdp: string) =>
      page.evaluate(
        (answer) =>
          (window as ProbeWindow).peer!.setRemoteDescription({ type: 'answer', sdp: answer }),
        sdp,
      ),
    /**
     * A lost radio: the media ends without a farewell, the page is offline for `ms` and then has
     * the network back.
     */
    async drop(ms: number) {
      await page.evaluate(closePeers);
      await page.context().setOffline(true);
      await page.waitForTimeout(ms);
      await page.context().setOffline(false);
    },
    end: () => page.getByRole('button', { name: 'End call' }).first().click(),
    close: () => browser.close(),
  };
}

export type BrowserVoice = Awaited<ReturnType<typeof browserVoice>>;

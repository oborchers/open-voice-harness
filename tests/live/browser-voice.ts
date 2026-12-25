/** A headless browser supplies the WebRTC media of a paid probe. Its microphone plays a recording. */
import { chromium } from 'playwright';

type ProbeWindow = typeof window & {
  microphone: MediaStream;
  speak(samples: number[]): Promise<void>;
  peer?: RTCPeerConnection;
};

/** Runs inside the page: the microphone is silent until `speak` plays 24 kHz mono samples. */
function installMicrophone() {
  const context = new AudioContext({ sampleRate: 24000 });
  const destination = context.createMediaStreamDestination();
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
    source.start();
  };
  if (navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async () => {
      await context.resume();
      return destination.stream;
    };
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

/** With a `url` the page opens the web app there and starts a conversation. */
export async function browserVoice(samples: Int16Array, url?: string) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  if (url) {
    await page.addInitScript(installMicrophone);
    await page.goto(url);
    await page.getByRole('button', { name: 'Start conversation' }).click();
  } else await page.evaluate(installMicrophone);
  return {
    speak: () => page.evaluate((pcm) => (window as ProbeWindow).speak(pcm), Array.from(samples)),
    offer: () => page.evaluate(createOffer),
    answer: (sdp: string) =>
      page.evaluate(
        (answer) =>
          (window as ProbeWindow).peer!.setRemoteDescription({ type: 'answer', sdp: answer }),
        sdp,
      ),
    end: () => page.getByRole('button', { name: 'End call' }).first().click(),
    close: () => browser.close(),
  };
}

export type BrowserVoice = Awaited<ReturnType<typeof browserVoice>>;

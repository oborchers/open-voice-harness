import type { BrowserContext, Page } from 'playwright';
import { fixtureSdpAnswer } from '../fixtures/rtc-provider';

type PeerWindow = typeof window & {
  providerPeer?: RTCPeerConnection;
  /** Set by `speak`; read by the stubbed receiver of a page with a voice. */
  providerSpeaking?: boolean;
};

/**
 * Runs inside a page: a local media peer answers one offer. With a `voice` it offers an audio
 * track of its own, silent or with a tone.
 */
export async function answerOffer({ offer, voice }: { offer: string; voice?: 'silent' | 'tone' }) {
  const peer = new RTCPeerConnection();
  (window as PeerWindow).providerPeer = peer;
  window.addEventListener('pagehide', () => peer.close(), { once: true });
  await peer.setRemoteDescription({ type: 'offer', sdp: offer });
  if (voice) {
    const context = new AudioContext();
    const destination = context.createMediaStreamDestination();
    if (voice === 'tone') {
      const source = context.createOscillator();
      source.connect(destination);
      source.start();
    }
    peer.addTrack(destination.stream.getAudioTracks()[0]!, destination.stream);
  }
  await peer.setLocalDescription(await peer.createAnswer());
  if (peer.iceGatheringState !== 'complete')
    await new Promise<void>((ready) => {
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') ready();
      };
    });
  return peer.localDescription!.sdp;
}

/** Runs inside a page before the app. Headless workers may have no routable local candidate pair. */
function replaceFixtureAnswer(fixture: string, answer: typeof answerOffer, voice?: 'silent') {
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
      if (description.type !== 'answer' || description.sdp !== fixture)
        return super.setRemoteDescription(description);
      const offer = this.localDescription!.sdp;
      const sdp = await answer({ offer, ...(voice ? { voice } : {}) });
      await super.setRemoteDescription({ type: 'answer', sdp });
      Object.defineProperty(this, 'connectionState', { value: 'connected' });
      this.dispatchEvent(new Event('connectionstatechange'));
    }
  };
}

/**
 * Runs inside a page: while the voice speaks, the receiver reports audio samples and the meter
 * reads sound. No media has to flow between the two local peers.
 */
function stubReceivedVoice() {
  const view = window as PeerWindow;
  let samples = 0;
  const stats = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'getStats')!
    .value as () => Promise<RTCStatsReport>;
  RTCPeerConnection.prototype.getStats = async function (this: RTCPeerConnection) {
    const report = await stats.call(this);
    // After the first words the receiver stays in the report, so the page sees it fall silent.
    if (view.providerSpeaking) samples += 4800;
    else if (!samples) return report;
    const row = {
      id: 'fixture-voice',
      type: 'inbound-rtp',
      kind: 'audio',
      totalSamplesReceived: samples,
      jitterBufferEmittedCount: samples,
    };
    return new Map([...(report as unknown as Map<string, unknown>), [row.id, row]]);
  };
  const read = Object.getOwnPropertyDescriptor(AnalyserNode.prototype, 'getFloatTimeDomainData')!
    .value as (data: Float32Array) => void;
  AnalyserNode.prototype.getFloatTimeDomainData = function (data) {
    read.call(this, data);
    if (view.providerSpeaking) data.fill(0.5);
  };
}

/** Switches the voice of a page whose peer was installed with `voice`. */
export async function speak(page: Page, speaking: boolean): Promise<void> {
  await page.evaluate((value) => {
    (window as PeerWindow).providerSpeaking = value;
  }, speaking);
}

/** Gives the pages of a scripted provider a real local peer for its fixture answer. */
export async function localMediaPeer(
  target: Page | BrowserContext,
  { voice = false }: { voice?: boolean } = {},
): Promise<void> {
  const parameters = [JSON.stringify(fixtureSdpAnswer), answerOffer.toString()];
  if (voice) parameters.push(JSON.stringify('silent'));
  const stub = voice ? `(${stubReceivedVoice.toString()})();` : '';
  await target.addInitScript({
    // The stub patches the native prototype, so it runs before the class is replaced.
    content: `${stub}(${replaceFixtureAnswer.toString()})(${parameters.join(', ')});`,
  });
}

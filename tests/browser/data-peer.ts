import type { BrowserContext, Page } from 'playwright';
import { answeringPeer } from '../fixtures/gemini-page';

type ProviderWindow = typeof window & {
  providerOpened(answer: string): Promise<void>;
  providerCommand(answer: string, data: string): Promise<void>;
  providerDropped(answer: string): Promise<void>;
  providerSend(data: string): void;
  providerTone(hz: number, ms: number): void;
  providerHush(): void;
  providerClosed?: boolean;
};

/**
 * Runs inside a page before the app. It plays the provider's end of the media connection for a
 * fixture answer that names a scripted peer: it opens a data channel of its own with the label of
 * the page's channel and sends binary messages on it, as recorded from Google.
 */
function replaceDataPeerAnswer(speaks: boolean) {
  const view = window as unknown as ProviderWindow;
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    private fixture = '';

    override close(): void {
      if (this.fixture) void view.providerDropped(this.fixture);
      this.fixture = '';
      super.close();
    }

    override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
      const fixture = description.sdp ?? '';
      if (description.type !== 'answer' || !/s=data-peer-/.test(fixture))
        return super.setRemoteDescription(description);
      this.fixture = fixture;
      const provider = new Native();
      const found: RTCIceCandidate[] = [];
      provider.onicecandidate = ({ candidate }) => {
        if (candidate) found.push(candidate);
      };
      // Chromium decodes a received track, and counts its energy, only while something plays it.
      provider.ontrack = ({ track }) => {
        const sink = new Audio();
        sink.srcObject = new MediaStream([track]);
        void sink.play();
      };
      const own = provider.createDataChannel('events');
      own.onopen = () => void view.providerOpened(fixture);
      // A tone of one second stands for each answer that the stand-in starts.
      const voice = speaks ? new AudioContext() : undefined;
      const sound = voice?.createMediaStreamDestination();
      const running = new Set<OscillatorNode>();
      view.providerTone = (hz, ms) => {
        if (!voice) return;
        const tone = voice.createOscillator();
        tone.frequency.value = hz;
        tone.connect(sound!);
        tone.onended = () => running.delete(tone);
        running.add(tone);
        tone.start();
        tone.stop(voice.currentTime + ms / 1000);
      };
      view.providerHush = () => {
        for (const tone of running) tone.stop();
      };
      view.providerSend = (data) => {
        own.send(new TextEncoder().encode(data));
        if (data.includes('"output.audio.start"')) view.providerTone(440, 1000);
      };
      provider.ondatachannel = ({ channel }) => {
        channel.onmessage = ({ data }) => void view.providerCommand(fixture, String(data));
        channel.onclose = () => {
          view.providerClosed = true;
        };
      };
      // On one machine Chromium connects only when the candidates arrive on their own.
      const lines = this.localDescription!.sdp.split('\r\n');
      const plain = (sdp: string) =>
        sdp
          .split('\r\n')
          .filter((line) => !line.startsWith('a=candidate'))
          .join('\r\n');
      await provider.setRemoteDescription({ type: 'offer', sdp: plain(lines.join('\r\n')) });
      for (const track of sound?.stream.getTracks() ?? []) provider.addTrack(track, sound!.stream);
      await provider.setLocalDescription(await provider.createAnswer());
      if (provider.iceGatheringState !== 'complete')
        await new Promise<void>((ready) => {
          provider.onicegatheringstatechange = () => {
            if (provider.iceGatheringState === 'complete') ready();
          };
        });
      await super.setRemoteDescription({
        type: 'answer',
        sdp: plain(provider.localDescription!.sdp),
      });
      for (const candidate of found) await this.addIceCandidate(candidate);
      let media = -1;
      for (const line of lines) {
        if (line.startsWith('m=')) media++;
        if (line.startsWith('a=candidate'))
          await provider.addIceCandidate({ candidate: line.slice(2), sdpMLineIndex: media });
      }
    }
  };
}

/** Connects the pages to scripted providers that are operated over a forwarded data channel. */
export async function dataPeer(
  target: Page | BrowserContext,
  { speaks = false }: { speaks?: boolean } = {},
): Promise<void> {
  const owner = (source: { page: Page }) => source.page;
  await target.exposeBinding('providerOpened', (source, answer: string) => {
    const page = owner(source);
    const gone = () => {};
    answeringPeer(answer)?.attach({
      emit: (event) =>
        void page
          .evaluate(
            (data) => (window as unknown as ProviderWindow).providerSend(data),
            JSON.stringify(event),
          )
          .catch(gone),
      tone: (hz, ms) =>
        void page
          .evaluate(
            ([pitch, long]) => (window as unknown as ProviderWindow).providerTone(pitch!, long!),
            [hz, ms],
          )
          .catch(gone),
      hush: () =>
        void page.evaluate(() => (window as unknown as ProviderWindow).providerHush()).catch(gone),
    });
  });
  await target.exposeBinding('providerCommand', (_source, answer: string, data: string) => {
    answeringPeer(answer)?.command(data);
  });
  await target.exposeBinding('providerDropped', (_source, answer: string) => {
    answeringPeer(answer)?.dropped?.();
  });
  await target.addInitScript(replaceDataPeerAnswer, speaks);
}

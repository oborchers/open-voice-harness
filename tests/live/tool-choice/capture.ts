/**
 * Records in the page what a call receives, from the first moment of the connection and without a
 * change to the product. Two sources: the received track as the browser plays it, and the Opus
 * frames as they arrived, taken before the jitter buffer and decoded on their own.
 */
import type { Page } from 'playwright';

export const captureRate = 24000;

export interface CapturedAudio {
  /** Wall clock time of the first sample. */
  startMs: number;
  samples: Int16Array;
}
export interface Capture {
  /** Null where the browser gave the source no audio. `errors` says why, if it knows. */
  played: CapturedAudio | null;
  delivered: CapturedAudio | null;
  codec: string;
  errors: string[];
}

interface Encoded {
  data: ArrayBuffer;
  rtp: number;
  at: number;
  mime: string;
}
interface PageAudio {
  startMs: number;
  pcm: string;
}
interface PageCapture {
  played: PageAudio | null;
  delivered: PageAudio | null;
  codec: string;
  errors: string[];
}
type CaptureWindow = typeof window & { captured?(): Promise<PageCapture> };

/** Runs inside the page before the app, so every peer of the app is tapped as it is made. */
function tapPeers() {
  const view = window as CaptureWindow;
  const errors: string[] = [];
  const blocks: Float32Array[] = [];
  const frames: Encoded[] = [];
  let playedAt = 0;
  let tracks = 0;
  const failed = (what: string) => (error: unknown) =>
    void errors.push(`${what}: ${String(error)}`);
  const script = (code: string) =>
    URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const context = new AudioContext({ sampleRate: 48000 });
  // Loaded before any call, so the tap starts in the same task as the track arrives.
  const loaded = context.audioWorklet.addModule(
    script(`registerProcessor('capture', class extends AudioWorkletProcessor {
      process([input]) {
        this.port.postMessage(input[0] ? input[0].slice() : new Float32Array(128));
        return true;
      }
    });`),
  );
  const worker = new Worker(
    script(`onrtctransform = ({ transformer }) => {
      transformer.readable.pipeThrough(new TransformStream({
        transform(frame, controller) {
          postMessage({ data: frame.data.slice(0), rtp: frame.timestamp,
            at: performance.timeOrigin + performance.now(),
            mime: frame.getMetadata().mimeType ?? '' });
          controller.enqueue(frame);
        },
      })).pipeTo(transformer.writable);
    };`),
  );
  worker.onmessage = ({ data }: MessageEvent<Encoded>) => frames.push(data);

  function tap({ track, receiver }: RTCTrackEvent): void {
    // A second connection would mix its audio into the first.
    if (track.kind !== 'audio' || tracks++) return;
    try {
      receiver.transform = new RTCRtpScriptTransform(worker, {});
    } catch (error) {
      failed('encoded frames')(error);
    }
    void context.resume();
    void loaded.then(() => {
      const node = new AudioWorkletNode(context, 'capture');
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        playedAt ||= performance.timeOrigin + performance.now();
        blocks.push(data);
      };
      context.createMediaStreamSource(new MediaStream([track])).connect(node);
      node.connect(context.destination);
    }, failed('track tap'));
  }

  const Peer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Peer {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      this.addEventListener('track', tap);
    }
  };

  /** 48 kHz floats as 24 kHz PCM16 in base64. */
  function encode(samples: Float32Array): string {
    const half = new Int16Array(Math.floor(samples.length / 2));
    for (let i = 0; i < half.length; i++) {
      const value = (samples[2 * i]! + samples[2 * i + 1]!) / 2;
      half[i] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
    }
    const bytes = new Uint8Array(half.buffer);
    let text = '';
    for (let at = 0; at < bytes.length; at += 8192)
      text += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return btoa(text);
  }

  /** The newest frame of a redundant packet (RFC 2198), which follows its older copies. */
  function primary(bytes: Uint8Array): Uint8Array {
    let header = 0;
    let older = 0;
    for (; bytes[header]! & 0x80; header += 4)
      older += ((bytes[header + 2]! & 3) << 8) | bytes[header + 3]!;
    return bytes.subarray(header + 1 + older);
  }

  /**
   * Puts each frame at its RTP distance from the one before, so a frame that never came stays
   * silent. A sender that stops in a pause may not move its RTP time on, so a frame that arrived
   * much later than that goes to its arrival time.
   */
  async function decode(): Promise<Float32Array> {
    const decoded: Float32Array[] = [];
    const decoder = new AudioDecoder({
      output(audio) {
        const samples = new Float32Array(audio.numberOfFrames);
        audio.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        decoded.push(samples);
        audio.close();
      },
      error: failed('decoder'),
    });
    decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
    const places: number[] = [];
    let previous = frames[0]!.rtp;
    let position = 0;
    for (const frame of frames) {
      const bytes = new Uint8Array(frame.data);
      const data = /red/i.test(frame.mime) ? primary(bytes) : bytes;
      // A packet without audio, as for padding, has nothing to decode and leaves its place silent.
      if (!data.length) continue;
      // The decoder returns one output per chunk, in order.
      position += (frame.rtp - previous) | 0;
      previous = frame.rtp;
      const arrived = (frame.at - frames[0]!.at) * 48;
      if (arrived - position > 24000) position = Math.round(arrived);
      places.push(position);
      const timestamp = Math.max(0, Math.round((position / 48000) * 1e6));
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data }));
    }
    await decoder.flush();
    decoder.close();
    const length = Math.max(0, ...decoded.map((samples, i) => places[i]! + samples.length));
    const whole = new Float32Array(length);
    decoded.forEach((samples, i) => {
      if (places[i]! >= 0) whole.set(samples, places[i]);
    });
    return whole;
  }

  view.captured = async () => {
    const whole = new Float32Array(blocks.reduce((sum, block) => sum + block.length, 0));
    let at = 0;
    for (const block of blocks) {
      whole.set(block, at);
      at += block.length;
    }
    let delivered: PageAudio | null = null;
    if (frames.length)
      try {
        delivered = { startMs: frames[0]!.at, pcm: encode(await decode()) };
      } catch (error) {
        failed('decoding')(error);
      }
    return {
      played: blocks.length ? { startMs: playedAt, pcm: encode(whole) } : null,
      delivered,
      codec: frames[0]?.mime ?? '',
      errors,
    };
  };
}

export async function installCapture(page: Page): Promise<void> {
  await page.addInitScript(tapPeers);
}

const audio = (source: PageAudio | null): CapturedAudio | null => {
  if (!source) return null;
  const bytes = Uint8Array.from(Buffer.from(source.pcm, 'base64'));
  return { startMs: source.startMs, samples: new Int16Array(bytes.buffer) };
};

/** What the page recorded so far, or undefined on a page without the tap. */
export async function readCapture(page: Page): Promise<Capture | undefined> {
  const captured = await page.evaluate(() => (window as CaptureWindow).captured?.());
  if (!captured) return undefined;
  const { played, delivered, codec, errors } = captured;
  return { played: audio(played), delivered: audio(delivered), codec, errors };
}

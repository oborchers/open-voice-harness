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
/** Why the app's playback element did not play. */
export type Held = 'muted' | 'paused';
export interface Capture {
  /** Null where the browser gave the source no audio. `errors` says why, if it knows. */
  played: CapturedAudio | null;
  delivered: CapturedAudio | null;
  codec: string;
  /** The call replaced its connection, and only the first one is recorded. */
  replaced: boolean;
  /** Set when the app's element did not play within the first second of sound. */
  held: Held | null;
  /**
   * What the app's element let through of each connection in turn, silent while it was held. A call
   * that lost its connection has a second one.
   */
  connections: CapturedAudio[];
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
  replaced: boolean;
  held: Held | null;
  connections: PageAudio[];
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
  let soundAt = 0;
  let held: Held | null = null;
  const connections: { startMs: number; blocks: Float32Array[] }[] = [];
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

  // The element that the app gives a received track is the one that the user hears.
  const players = new Map<MediaStreamTrack, HTMLMediaElement>();
  const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')!;
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    ...source,
    set(this: HTMLMediaElement, value: MediaProvider | null) {
      if (value instanceof MediaStream)
        for (const track of value.getAudioTracks()) players.set(track, this);
      source.set!.call(this, value);
    },
  });
  function holding(element: HTMLMediaElement | undefined): Held | null {
    if (!element || element.paused) return 'paused';
    return element.muted ? 'muted' : null;
  }

  /** Watches the element from the first audible sample of the track, about -40 dBFS, on. */
  function heard(samples: Float32Array, track: MediaStreamTrack): void {
    const now = performance.timeOrigin + performance.now();
    playedAt ||= now;
    blocks.push(samples);
    if (!soundAt && samples.some((value) => Math.abs(value) > 0.01)) soundAt = now;
    if (soundAt && now - soundAt < 1000) held ??= holding(players.get(track));
  }

  /** Keeps what the element let through, so a muted or paused answer reads as silence. */
  function pass(
    connection: (typeof connections)[number],
    samples: Float32Array,
    track: MediaStreamTrack,
  ): void {
    const element = players.get(track);
    const silent = holding(element) !== null || element!.volume === 0;
    connection.startMs ||= performance.timeOrigin + performance.now();
    connection.blocks.push(silent ? new Float32Array(samples.length) : samples);
  }

  function tap({ track, receiver }: RTCTrackEvent): void {
    if (track.kind !== 'audio') return;
    // Only the first connection is recorded as it arrived, a later one only as it was played.
    const first = !connections.length;
    const connection = { startMs: 0, blocks: [] as Float32Array[] };
    connections.push(connection);
    if (first)
      try {
        receiver.transform = new RTCRtpScriptTransform(worker, {});
      } catch (error) {
        failed('encoded frames')(error);
      }
    void context.resume();
    void loaded.then(() => {
      const node = new AudioWorkletNode(context, 'capture');
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        pass(connection, data, track);
        if (first) heard(data, track);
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

  /** The blocks of a redundant packet (RFC 2198): older copies, then the newest frame. */
  function split(bytes: Uint8Array): { offset: number; data: Uint8Array }[] {
    const older: { offset: number; length: number }[] = [];
    let at = 0;
    for (; bytes[at]! & 0x80; at += 4)
      older.push({
        offset: (bytes[at + 1]! << 6) | (bytes[at + 2]! >> 2),
        length: ((bytes[at + 2]! & 3) << 8) | bytes[at + 3]!,
      });
    at += 1;
    const found = older.map(({ offset, length }) => ({
      offset,
      data: bytes.subarray(at, (at += length)),
    }));
    return [...found, { offset: 0, data: bytes.subarray(at) }];
  }

  /**
   * One Opus frame per RTP time, in that order. A copy in a later packet fills the place of a lost
   * one. A packet without audio, as for padding, leaves its place silent.
   */
  function received() {
    const byTime = new Map<number, { rtp: number; at: number; data: Uint8Array }>();
    for (const { rtp, at, mime, data: packet } of frames) {
      const bytes = new Uint8Array(packet);
      const parts = /red/i.test(mime) ? split(bytes) : [{ offset: 0, data: bytes }];
      for (const { offset, data } of parts) {
        const time = (rtp - offset) >>> 0;
        if (data.length && (!offset || !byTime.has(time)))
          byTime.set(time, { rtp: time, at, data });
      }
    }
    const first = frames[0]!.rtp;
    return [...byTime.values()].sort((a, b) => ((a.rtp - first) | 0) - ((b.rtp - first) | 0));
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
    const ordered = received();
    let previous = ordered[0]?.rtp ?? 0;
    let position = 0;
    for (const { rtp, at, data } of ordered) {
      position += (rtp - previous) | 0;
      previous = rtp;
      const arrived = (at - frames[0]!.at) * 48;
      if (arrived - position > 24000) position = Math.round(arrived);
      // The decoder returns one output per chunk, in order.
      places.push(position);
      const timestamp = Math.round((position / 48000) * 1e6);
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data }));
    }
    await decoder.flush();
    decoder.close();
    const length = Math.max(0, ...decoded.map((samples, i) => places[i]! + samples.length));
    const whole = new Float32Array(length);
    decoded.forEach((samples, i) => whole.set(samples, places[i]));
    return whole;
  }

  function joined(parts: Float32Array[]): Float32Array {
    const whole = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      whole.set(part, at);
      at += part.length;
    }
    return whole;
  }

  view.captured = async () => {
    const whole = joined(blocks);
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
      replaced: connections.length > 1,
      held,
      connections: connections
        .filter((connection) => connection.blocks.length)
        .map(({ startMs, blocks: parts }) => ({ startMs, pcm: encode(joined(parts)) })),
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
  const { played, delivered, connections, ...rest } = captured;
  return {
    ...rest,
    played: audio(played),
    delivered: audio(delivered),
    connections: connections.map((connection) => audio(connection)!),
  };
}

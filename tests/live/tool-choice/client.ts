/**
 * The caller side of a run. A real provider needs the web app with real media, so whatever
 * transport the app uses for it applies. The replacement needs no media.
 */
import { client } from '../../integration/live-tool-helper';
import { browserVoice } from '../browser-voice';
import { installCapture, readCapture, type Capture } from './capture';

interface ProbeClient {
  /** Plays a recording into the microphone. Without one, as for the replacement, nothing sounds. */
  speak(samples: Int16Array): Promise<void>;
  /** The audio energy that the peers of the page received. Only the web app has peers. */
  received?(): Promise<number>;
  /** What the page recorded, where the tap of `capture.ts` runs in it. */
  capture?(): Promise<Capture | undefined>;
  /** Loses the network and every media connection for `ms`. Only the web app has them. */
  drop?(ms: number): Promise<void>;
  close(): Promise<void>;
}
type Prepare = Parameters<typeof browserVoice>[2];
/** `zone` is the time zone that the caller's side reports. */
export type Connect = (url: string, prepare?: Prepare, zone?: string) => Promise<ProbeClient>;

/**
 * The web app in a headless browser. Its microphone is silent between recordings. `prepare` runs
 * before the app, as to stand in for the provider's end of the media connection.
 */
export const browserClient = async (url: string, prepare?: Prepare, zone?: string) => {
  const voice = await browserVoice(new Int16Array(), url, prepare, zone);
  return {
    received: () => voice.received(),
    capture: () => readCapture(voice.page),
    drop: (ms: number) => voice.drop(ms),
    async speak(samples: Int16Array) {
      if (samples.length) await voice.speak(samples);
    },
    async close() {
      await voice.end().catch(() => {});
      await voice.close();
    },
  };
};

/** The same web app with its page recording what it receives. */
export const recordingClient = (url: string, prepare?: Prepare, zone?: string) =>
  browserClient(
    url,
    async (page) => {
      // A stand-in for the provider's end comes first, so the tap leaves its peers alone.
      await prepare?.(page);
      await installCapture(page);
    },
    zone,
  );

export const socketClient: Connect = async (url, _prepare, timeZone) => {
  const cleanup: (() => void)[] = [];
  await client(url, cleanup, {
    type: 'hello',
    version: 1,
    newStart: true,
    capabilities: ['rtc'],
    ...(timeZone ? { timeZone } : {}),
  });
  return {
    speak: () => Promise.resolve(),
    close: () => {
      for (const close of cleanup) close();
      return Promise.resolve();
    },
  };
};

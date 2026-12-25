/**
 * The caller side of a run. A real provider needs the web app with real media, so whatever
 * transport the app uses for it applies. The replacement needs no media.
 */
import { client } from '../../integration/live-tool-helper';
import { browserVoice } from '../browser-voice';

interface ProbeClient {
  /** Plays a recording into the microphone. Without one, as for the replacement, nothing sounds. */
  speak(samples: Int16Array): Promise<void>;
  /** The audio energy that the peers of the page received. Only the web app has peers. */
  received?(): Promise<number>;
  close(): Promise<void>;
}
export type Connect = (url: string) => Promise<ProbeClient>;

/**
 * The web app in a headless browser. Its microphone is silent between recordings. `prepare` runs
 * before the app, as to stand in for the provider's end of the media connection.
 */
export const browserClient = async (url: string, prepare?: Parameters<typeof browserVoice>[2]) => {
  const voice = await browserVoice(new Int16Array(), url, prepare);
  return {
    received: () => voice.received(),
    async speak(samples: Int16Array) {
      if (samples.length) await voice.speak(samples);
    },
    async close() {
      await voice.end().catch(() => {});
      await voice.close();
    },
  };
};

export const socketClient: Connect = async (url) => {
  const cleanup: (() => void)[] = [];
  await client(url, cleanup);
  return {
    speak: () => Promise.resolve(),
    close: () => {
      for (const close of cleanup) close();
      return Promise.resolve();
    },
  };
};

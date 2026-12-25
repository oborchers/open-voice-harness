/**
 * The caller side of a run. A real provider needs the web app with real media, so whatever
 * transport the app uses for it applies. The replacement needs no media.
 */
import { client } from '../../integration/live-tool-helper';
import { browserVoice } from '../browser-voice';

interface ProbeClient {
  close(): Promise<void>;
}
export type Connect = (url: string) => Promise<ProbeClient>;

/** The web app in a headless browser with a silent microphone. */
export const browserClient: Connect = async (url) => {
  const voice = await browserVoice(new Int16Array(), url);
  return {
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
    close: () => {
      for (const close of cleanup) close();
      return Promise.resolve();
    },
  };
};

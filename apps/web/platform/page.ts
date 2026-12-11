import { VoiceClient } from '../client/controller';
import { BrowserDevice } from './device';
import { connectBrowser, browserScheduler } from './network';

interface PageClient {
  readonly phase: string;
  start(): Promise<void>;
  stopPlayback(): void;
  finish(): Promise<void>;
}
const clientFor = (status: (text: string) => void): PageClient =>
  new VoiceClient({
    status,
    connect: connectBrowser,
    scheduler: browserScheduler,
    device: (events) => new BrowserDevice(events),
  });
export function mountPage(page: Document, factory = clientFor): void {
  const start = page.querySelector<HTMLButtonElement>('#start')!;
  const stop = page.querySelector<HTMLButtonElement>('#stop')!;
  const end = page.querySelector<HTMLButtonElement>('#end')!;
  const status = page.querySelector<HTMLElement>('#status')!;
  const client = factory((text) => {
    status.textContent = text;
    start.disabled = client.phase !== 'idle';
    end.disabled = client.phase === 'idle';
    stop.disabled = client.phase !== 'active';
  });
  page.defaultView?.addEventListener('pagehide', () => {
    void client.finish().catch(() => {});
  });
  start.onclick = () => {
    void client.start().catch(() => {
      status.textContent = 'audio_start_failed';
    });
  };
  stop.onclick = () => client.stopPlayback();
  end.onclick = () => {
    void client.finish().catch(() => {
      status.textContent = 'audio_close_failed';
    });
  };
}

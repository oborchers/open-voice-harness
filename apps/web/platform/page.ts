import { VoiceClient } from '../client/controller';
import { connectEvents } from './events';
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
export function mountPage(page: Document, factory = clientFor, subscribe = connectEvents): void {
  const start = page.querySelector<HTMLButtonElement>('#start')!;
  const stop = page.querySelector<HTMLButtonElement>('#stop')!;
  const end = page.querySelector<HTMLButtonElement>('#end')!;
  const status = page.querySelector<HTMLElement>('#status')!;
  const client = factory((text) => {
    const messages: Record<string, string> = {
      silence_timeout: 'Conversation ended after a long silence. Start again to continue.',
      client_outdated: 'Browser client outdated. Reload this page before starting again.',
      connection_failed: 'Connection failed after 3 retries. Check the connection and start again.',
      provider_unavailable:
        'Voice connection failed after 3 retries. Check the connection and start again.',
    };
    status.textContent = messages[text] ?? text;
    start.disabled = client.phase !== 'idle';
    end.disabled = client.phase === 'idle';
    stop.disabled = client.phase !== 'active';
  });
  const log = page.querySelector<HTMLElement>('#events');
  const notice = page.querySelector<HTMLElement>('#event-status');
  const disconnectEvents = subscribe({
    snapshot(snapshot) {
      if (log)
        log.textContent = `${snapshot.tasks.length} tasks, ${snapshot.requests.length} questions, ${snapshot.messages.length} messages pending.`;
    },
    event(event) {
      if (!log) return;
      const text = eventText(event.type, event.data);
      if (!text) return;
      const line = page.createElement('p');
      line.textContent = text;
      log.appendChild(line);
    },
    signIn() {
      if (notice)
        notice.textContent = 'Sign in again to receive updates. Open Manage sign-in below.';
    },
    reload() {
      if (notice)
        notice.textContent = 'Updates could not be recovered. Fully reload this page to continue.';
    },
  });
  page.defaultView?.addEventListener('pagehide', () => {
    disconnectEvents();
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

function eventText(type: string, value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const data = value as Record<string, unknown>;
  const content =
    data.data && typeof data.data === 'object' && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : data;
  const text = content.text ?? content.title ?? content.summary ?? content.question;
  if (typeof text !== 'string') return;
  if (type === 'live.transcript') return `${data.role === 'user' ? 'You' : 'Assistant'}: ${text}`;
  return typeof data.state === 'string' ? `${text}: ${data.state}` : text;
}

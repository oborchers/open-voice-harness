import { liveHttpRejected, LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveAdapterPorts, LiveAuthorization, LiveSocket } from '@ovh/core/contracts';
import { geminiProviderKeys } from './provider-events';
import { object, text } from './protocol';

const api = 'https://generativelanguage.googleapis.com/v1beta';
export const geminiLiveUrl = 'wss://generativelanguage.googleapis.com/v1beta/interactions/live';

// A killed page keeps its interaction for up to 45 seconds. Twice that is enough.
const END_ATTEMPTS = 45;
const END_RETRY_MS = 2000;
const END_ANSWER_MS = 5000;

/** Creation, SDP exchange and the end of one Live Interactions session. Audio never passes here. */
export class GeminiInteractions {
  constructor(
    private readonly ports: Pick<LiveAdapterPorts, 'http' | 'socket' | 'scheduler' | 'voices'>,
    private readonly authorization: LiveAuthorization,
  ) {}

  get voices() {
    return this.ports.voices;
  }

  async create(body: object, signal?: AbortSignal, authorized?: () => void): Promise<string> {
    const created = await this.post(`${api}/interactions`, body, signal, authorized);
    const id = text(created['id']);
    if (!id) throw new Error('Invalid Gemini interaction response');
    return id;
  }

  async exchange(id: string, offer: string, signal?: AbortSignal): Promise<string> {
    const url = `${api}/interactions/${encodeURIComponent(id)}:webrtc`;
    const answer = text((await this.post(url, { offer_sdp: offer }, signal))['answer_sdp']);
    if (!answer || answer.length > 48000) throw new Error('Invalid Gemini SDP response');
    return answer;
  }

  private async post(url: string, body: object, signal?: AbortSignal, authorized?: () => void) {
    const response = await this.ports.http({
      url,
      authorization: this.authorization,
      body,
      ...(signal ? { signal } : {}),
      ...(authorized ? { authorized } : {}),
    });
    if (response.status >= 200 && response.status < 300) return object(await response.json());
    const message = await (
      response.text?.() ?? response.json().then((value) => JSON.stringify(value))
    ).catch(() => 'No provider response text');
    const cause = { type: 'http', status: response.status, message };
    throw liveHttpRejected(response.status)
      ? new LiveConnectionRejected('Gemini Live session rejected', { cause })
      : new Error('Gemini Live session creation failed', { cause });
  }

  /**
   * Cancels an interaction over a short control connection, which carries no audio. Google refuses
   * it while the page still counts as connected, so it asks again until the session is free.
   */
  end(id: string, unconfirmed: () => void, attempt = 0): void {
    this.ports.scheduler.after(END_RETRY_MS, () => {
      this.cancelOnce(id, (ended) => {
        if (ended) return;
        if (attempt + 1 < END_ATTEMPTS) this.end(id, unconfirmed, attempt + 1);
        else unconfirmed();
      });
    });
  }

  private cancelOnce(id: string, done: (ended: boolean) => void): void {
    let settled = false;
    let socket: LiveSocket | undefined;
    const finish = (ended: boolean) => {
      if (settled) return;
      settled = true;
      cancel();
      socket?.close();
      done(ended);
    };
    const cancel = this.ports.scheduler.after(END_ANSWER_MS, () => finish(false));
    const send = (frame: object) => socket?.send(JSON.stringify(frame));
    try {
      socket = this.ports.socket({ url: geminiLiveUrl, authorization: this.authorization }).open({
        open: () => send({ event_type: geminiProviderKeys.connect, id }),
        message: (data) => this.ending(data, send, finish),
        closed: () => finish(false),
        error: (failure) => finish(failure === 'rejected'),
      });
    } catch (error) {
      finish(error instanceof LiveConnectionRejected);
    }
  }

  private ending(
    data: string,
    send: (frame: object) => void,
    finish: (ended: boolean) => void,
  ): void {
    let event: Record<string, unknown>;
    try {
      event = object(JSON.parse(data));
    } catch {
      return;
    }
    const type = event['event_type'];
    if (type === geminiProviderKeys.connected) send({ event_type: geminiProviderKeys.cancel });
    else if (type === geminiProviderKeys.cancelled || type === geminiProviderKeys.completed)
      finish(true);
    // Every other refusal says that there is nothing left to cancel.
    else if (type === 'error')
      finish(!text(object(event['error'])['message']).includes('already connected'));
  }
}

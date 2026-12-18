import type { MobileCall } from './mobile-call';

export interface KeyClient {
  mute(muted: boolean): void;
  setSound?(off: boolean): void;
  audioDiagnostics?(): string | undefined;
}
type RecordEvent = (event: string, detail: string) => void;

/** The microphone key and the sound key of a call, and whether audio needs the person's tap. */
export class CallKeys {
  muted = false;
  soundOff = false;
  /** Audio is paused or lost until the person resumes it. */
  interrupted = false;
  private readonly client: () => KeyClient;
  private readonly mobile: MobileCall | undefined;
  private readonly record: RecordEvent | undefined;
  private readonly changed: () => void;
  constructor(options: {
    client: () => KeyClient;
    mobile: MobileCall | undefined;
    record: RecordEvent | undefined;
    changed: () => void;
  }) {
    ({
      client: this.client,
      mobile: this.mobile,
      record: this.record,
      changed: this.changed,
    } = options);
  }
  /** The keys never change each other: the sound key leaves the microphone alone, and vice versa. */
  reset(): void {
    this.muted = this.soundOff = this.interrupted = false;
  }
  mute(muted: boolean): void {
    this.muted = muted;
    const client = this.client();
    this.mobile?.mute(muted);
    client.mute(muted);
    this.record?.('microphone mute', this.detail(muted, client));
    this.changed();
  }
  setSound(off: boolean): void {
    this.soundOff = off;
    this.client().setSound?.(off);
    this.record?.('sound', `off=${off}`);
    this.changed();
  }
  private detail(muted: boolean, client: KeyClient): string {
    return [
      `muted=${muted}`,
      client.audioDiagnostics?.(),
      this.mobile && `audioSession.state=${this.mobile.audioState()}`,
    ]
      .filter(Boolean)
      .join(', ');
  }
}

import type { DeviceState } from '../client/ports';
import { MediaLog, type Intervention } from './media-log';

/** The reports of one call device, all on one clock and through one place. */
export class DeviceLog {
  readonly media: MediaLog;
  readonly microphone: MicrophoneLog;
  readonly relay: RelayOutputLog;

  constructor(now: () => number, send: (state: DeviceState) => void) {
    this.media = new MediaLog(now, send);
    this.microphone = new MicrophoneLog(this.media);
    this.relay = new RelayOutputLog(this.media);
  }
}

/** Reports the microphone once per change of what it sends or why it does not. */
export class MicrophoneLog {
  private paused = '';
  private standby = false;

  constructor(private readonly log: MediaLog) {}

  enabled(enabled: boolean, reason: string): void {
    const sending = enabled && !this.standby;
    const paused = sending ? '' : reason;
    if (paused === this.paused) return;
    this.paused = paused;
    this.log.intervention('microphone', sending ? 'released' : 'paused', reason);
  }

  /** A closed standby stops the WebSocket microphone. Waking a muted one releases nothing. */
  power(standby: boolean, enabled: boolean): void {
    if (standby === this.standby) return;
    this.standby = standby;
    if (standby) this.enabled(false, 'standby');
    else if (enabled) this.enabled(true, 'wake');
  }

  replaced(reason: string): void {
    this.log.intervention('microphone', 'replaced', reason);
  }
}

/** The WebSocket player's output. Silence outranks ducking, so only audible changes are reported. */
export class RelayOutputLog {
  private silenced = false;
  private lowered = false;
  private reported: Intervention['action'] = 'released';

  constructor(private readonly log: MediaLog) {}

  silence(soundOff: boolean, elementPaused: boolean): void {
    this.silenced = soundOff || elementPaused;
    this.note(soundOff ? 'sound_off' : elementPaused ? 'element_paused' : 'sound_on');
  }

  duck(lowered: boolean): void {
    this.lowered = lowered;
    this.note(lowered ? 'speech_suspected' : 'suspicion_over');
  }

  private note(reason: string): void {
    const action = this.silenced ? 'muted' : this.lowered ? 'lowered' : 'released';
    if (action === this.reported) return;
    this.reported = action;
    this.log.intervention('output', action, reason);
  }
}

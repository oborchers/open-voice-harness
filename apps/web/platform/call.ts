import { VoiceClient } from '../client/controller';
import type { CallState, Phase } from '../state/call';
import { BrowserDevice } from './device';
import { connectBrowser, browserScheduler } from './network';

export interface Call {
  /**
   * Must run inside the user's tap. `select` runs after the microphone is allowed;
   * `current` turns false once this start has been ended.
   */
  start(select: (current: () => boolean) => Promise<void>): void;
  stopPlayback(): void;
  /** Silences the microphone without ending the call. */
  mute(muted: boolean): void;
  finish(): void;
}
interface CallClient {
  mute(muted: boolean): void;
  readonly phase: Phase;
  start(): Promise<void>;
  stopPlayback(): void;
  finish(): Promise<void>;
}
/** `claim` binds a device to the selection of the start that created it. */
export type ClientFactory = (
  status: (key: string) => void,
  claim: () => () => Promise<void>,
) => CallClient;

const voiceClient: ClientFactory = (status, claim) =>
  new VoiceClient({
    status,
    connect: connectBrowser,
    scheduler: browserScheduler,
    device: (events) => {
      const device = new BrowserDevice(events);
      const prepare = device.prepare.bind(device);
      const select = claim();
      device.prepare = async () => {
        await prepare();
        await select();
      };
      return device;
    },
  });

export function createCall(changed: (state: CallState) => void, factory = voiceClient): Call {
  let pending: () => Promise<void> = () => Promise.resolve();
  let attempt = 0;
  const report = (status: string) => changed({ phase: client.phase, status });
  const client = factory(report, () => pending);
  return {
    start(next) {
      if (client.phase !== 'idle') return;
      const own = ++attempt;
      const current = () => own === attempt;
      pending = () => (current() ? next(current) : Promise.resolve());
      void client.start().catch(() => report('audio_start_failed'));
    },
    stopPlayback: () => client.stopPlayback(),
    mute: (muted) => client.mute(muted),
    finish() {
      attempt++;
      void client.finish().catch(() => report('audio_close_failed'));
    },
  };
}

import type { DeviceState } from '../client/ports';

export type Intervention = NonNullable<DeviceState['intervention']>;
export type ReceptionReport = NonNullable<DeviceState['reception']>;

const perMinute = 60;

/**
 * The one place that reports what this page did to the call audio and how answers arrived.
 * Every change of output or microphone goes through here, with its reason. Nothing here
 * changes audio, and a noisy device cannot fill the session log.
 */
export class MediaLog {
  private window = -Infinity;
  private count = 0;

  constructor(
    private readonly now: () => number,
    private readonly send: (state: DeviceState) => void,
  ) {}

  intervention(
    target: Intervention['target'],
    action: Intervention['action'],
    reason: string,
  ): void {
    this.emit({ intervention: { target, action, reason } });
  }

  reception(reception: ReceptionReport): void {
    this.emit({ reception });
  }

  private emit(body: Pick<DeviceState, 'intervention' | 'reception'>): void {
    const time = this.now();
    if (time - this.window >= 60_000) [this.window, this.count] = [time, 0];
    if (this.count++ < perMinute) this.send({ time, ...body });
  }
}

/** The log of a connection that has no call device around it. */
export const mediaLog = (clock: { now(): number }, events: { state(state: DeviceState): void }) =>
  new MediaLog(
    () => clock.now(),
    (state) => events.state(state),
  );

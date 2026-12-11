import type { ClientLink, Scheduler } from '@ovh/core/contracts';
import type { ClientPorts } from './ports';

/** Socket generations suppress late close/data callbacks from replaced links. */
export class Reconnect {
  private link: ClientLink | undefined;
  private generation = 0;
  private attempts = 0;
  private cancel: (() => void) | undefined;
  private stopped = false;
  constructor(
    private readonly ports: {
      connect: ClientPorts['connect'];
      scheduler: Scheduler;
      open: () => void;
      data: (value: string | Uint8Array) => void;
      lost: () => void;
      exhausted: () => void;
      limit: () => number;
    },
  ) {}
  start(): void {
    if (this.stopped) return;
    const generation = ++this.generation;
    try {
      this.link = this.ports.connect({
        open: () => {
          if (generation === this.generation) this.ports.open();
        },
        data: (data) => {
          if (generation === this.generation) this.ports.data(data);
        },
        closed: () => {
          if (generation === this.generation) this.lost();
        },
      });
    } catch {
      this.lost();
    }
  }
  send(data: string | Uint8Array): boolean {
    if (!this.link) return false;
    if (this.link.send(data)) return true;
    this.lost();
    return false;
  }
  private lost(): void {
    if (this.stopped) return;
    ++this.generation;
    this.link?.close();
    this.link = undefined;
    this.ports.lost();
    if (++this.attempts > this.ports.limit()) {
      this.ports.exhausted();
      return;
    }
    this.cancel = this.ports.scheduler.after(Math.min(4000, 250 * 2 ** (this.attempts - 1)), () =>
      this.start(),
    );
  }
  connected(): void {
    this.attempts = 0;
  }
  close(): void {
    this.stopped = true;
    this.generation++;
    this.cancel?.();
    this.cancel = undefined;
    this.link?.close();
    this.link = undefined;
  }
}

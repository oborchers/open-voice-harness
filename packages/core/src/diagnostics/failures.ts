import {
  runtimeErrorClass,
  type Clock,
  type DatabasePort,
  type RuntimeFailure,
  type SessionId,
} from '../contracts';

export class RuntimeFailures {
  private minute: number | undefined;
  private readonly events = new Map<string, number | null>();

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    private readonly log?: (failure: RuntimeFailure) => void,
  ) {}

  record(id: SessionId, failure: RuntimeFailure, append: (data: RuntimeFailure) => number): void {
    const minute = Math.floor(Date.parse(this.clock.now()) / 60_000);
    if (minute !== this.minute) {
      this.events.clear();
      this.minute = minute;
    }
    const key = JSON.stringify([id, failure.category, failure.location, failure.errorClass]);
    const seq = this.events.get(key);
    if (seq === null) return;
    try {
      if (seq === undefined) {
        this.events.set(key, null);
        this.log?.(failure);
        this.events.set(key, append({ ...failure, count: 1 }));
      } else {
        this.increment(id, seq);
      }
    } catch (error) {
      this.events.set(key, null);
      this.log?.({
        category: 'internal',
        location: 'runtime.record_failure',
        errorClass: runtimeErrorClass(error),
      });
    }
  }

  private increment(id: SessionId, seq: number): void {
    // Keep the original cursor. A fresh report reads the accumulated count.
    this.db
      .query(
        `
      UPDATE events
      SET value=json_set(value, '$.data.count', json_extract(value, '$.data.count') + 1)
      WHERE seq=? AND session_id=? AND json_extract(value, '$.type')='runtime.failure'
    `,
      )
      .run(seq, id);
  }
}

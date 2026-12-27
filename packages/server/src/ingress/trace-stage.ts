import type { Event, Record as StateRecord } from '@ovh/core/contracts';

/** Exactly one word per stage. Nothing counts as proven that is not stored. */
export type StageStatus = 'confirmed' | 'open' | 'failed' | 'no evidence' | 'not observable';

export interface Stage {
  /** Stable name of the stage, for other readers of a trace. */
  key: string;
  label: string;
  status: StageStatus;
  time?: string;
  detail?: string;
  /** Since when an open stage waits, and when the other side last answered. */
  since?: string;
  answered?: string;
  /** Later evidence shows that nothing waits here, so the stage is no gap. */
  settled?: true;
}

interface StageFacts {
  time?: string | undefined;
  detail?: string;
  since?: string | undefined;
  answered?: string | undefined;
  settled?: boolean;
}

export function stage(
  key: string,
  label: string,
  status: StageStatus,
  { time, detail, since, answered, settled }: StageFacts = {},
): Stage {
  return {
    key,
    label,
    status,
    ...(time ? { time } : {}),
    ...(detail ? { detail } : {}),
    ...(since ? { since } : {}),
    ...(answered ? { answered } : {}),
    ...(settled ? { settled: true as const } : {}),
  };
}

export type Fields = { [key: string]: unknown };
export const fields = (value: unknown): Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};

/** Lookups over the events of one subject. */
export class Evidence {
  constructor(private readonly events: readonly Event[]) {}
  all(type: string, field: string, id: string): Event[] {
    return this.events.filter((event) => event.type === type && fields(event.data)[field] === id);
  }
  time(type: string, id: string): string | undefined {
    return this.all(type, 'id', id)[0]?.time;
  }
  /** Stored states of one record, oldest first. */
  history(id: string): { time: string; record: StateRecord }[] {
    return this.all('record.changed', 'id', id).map((event) => ({
      time: event.time,
      record: event.data as unknown as StateRecord,
    }));
  }
  /** When a record first looked like this. */
  since(id: string, match: (record: StateRecord) => boolean): string | undefined {
    return this.history(id).find(({ record }) => match(record))?.time;
  }
  /** The model acknowledged this context. */
  acknowledged(id: string): string | undefined {
    return this.all('live.injectAck', 'id', id)[0]?.time;
  }
  /** The server handed this context to the browser page, which sends it on. */
  sent(id: string): string | undefined {
    return this.events.find((event) => {
      const ids = fields(event.data)['ids'];
      return event.type === 'live.injectSent' && Array.isArray(ids) && ids.includes(id);
    })?.time;
  }
  requests(): Event[] {
    return this.type('tool.requested');
  }
  type(type: string): Event[] {
    return this.events.filter((event) => event.type === type);
  }
}

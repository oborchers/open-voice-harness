import type {
  Clock,
  DatabasePort,
  Decision,
  DecisionEntry,
  DecisionPut,
  Digest,
  Filed,
  FolderEvent,
  Identity,
  OrderItem,
  Record as StateRecord,
} from '../contracts';
import { Conflict } from '../kernel-errors';
import { DecisionRecords, refOf, type DecisionRow, type StoredEntry } from './records';
import { stable } from './rules';

export interface DecisionPorts {
  db: DatabasePort;
  clock: Clock;
  ids: Identity;
  digest: Digest;
  transaction<T>(work: () => T): T;
  /** Runs the work once for a key and returns the first result to a repeat. */
  once<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  announce(folder: string, type: FolderEvent['type'], refs: string[]): void;
  record(id: string): StateRecord | undefined;
  /** The number of what a reference names on the canvas. */
  number(folder: string, ref: string): number | undefined;
  /** Topics that other things of the working folder carry, with the area where they say one. */
  topics(folder: string): { topic: string; area?: string | null }[];
  /** The topic and area of a thing as filed by hand, given what its sender says. */
  filed(folder: string, key: string, sent: Filed): Filed;
  /** Tells of a stored change, with the decision as it was before. */
  saved(prior: DecisionRow | undefined, next: DecisionRow): void;
  /** What an order says about a thing of the canvas beside its name, such as its file. */
  describe(folder: string, ref: string): Partial<OrderItem>;
  /** Tells that the things under these references stand differently with an order. */
  sent(folder: string, refs: string[]): void;
}

/** The authenticated sender of a call and the name it goes by. */
export interface Author {
  principal: string;
  name: string;
}
/** Who reads. An agent reads its own decisions, and what it reads is sent on. The user has none. */
export interface Reader {
  principal?: string | undefined;
}

export class DecisionMissing extends Error {
  constructor(message = 'Decision not found') {
    super(message);
  }
}
/** A call that changed nothing, with the decision as it is now. */
export class DecisionRefused extends Conflict {
  constructor(
    message: string,
    readonly decision: Decision,
  ) {
    super(message);
  }
}

export function publicEntry({
  held: _held,
  read: _read,
  principals: _,
  ...entry
}: StoredEntry): DecisionEntry {
  return entry;
}

const artifactId = /art_[0-9A-HJKMNP-TV-Z]{26}/g;

/** What every operation on a decision needs. */
export class DecisionStorage {
  readonly records: DecisionRecords;
  constructor(readonly ports: DecisionPorts) {
    this.records = new DecisionRecords(ports.db);
  }
  now(): string {
    return this.ports.clock.now();
  }
  require(folder: string, id: string, principal?: string): DecisionRow {
    const row = this.records.find(folder, id);
    if (!row || (principal !== undefined && row.value.principal !== principal))
      throw new DecisionMissing();
    return row;
  }
  /** Over every field of an approval and the versions of the artifacts that it names. */
  fingerprint({ approval, refs, options }: DecisionPut): string | undefined {
    if (!approval) return;
    const places = [approval.text, ...(refs ?? []), ...(options ?? []).map(({ ref }) => ref ?? '')];
    const named = new Set(places.join(' ').match(artifactId) ?? []);
    const versions = [...named].sort().map((id) => {
      const data = this.ports.record(id)?.data as { revision?: number } | undefined;
      return [id, data?.revision ?? null];
    });
    return this.ports.digest.hash(stable({ approval, versions }));
  }
  /** A sender gets an answer only by reading it, so a reply to its other calls leaves it out. */
  view(row: DecisionRow, forSender = false): Decision {
    const { principal, answer, sent, closed_reason, superseded_by, report } = row.value;
    const { content } = row.value;
    const current = answer === undefined ? undefined : this.records.entry(answer);
    const entry = forSender && !current?.read ? undefined : current;
    const fingerprint = this.fingerprint(content);
    const number = this.ports.number(row.folder, refOf(row));
    return {
      id: row.id,
      ...(number ? { number } : {}),
      state: row.state,
      revision: row.revision,
      content: this.filed(row, content),
      principal,
      ...(fingerprint ? { fingerprint } : {}),
      ...(row.snoozedUntil ? { snoozed_until: row.snoozedUntil } : {}),
      ...(entry ? { answer: publicEntry(entry), passed_on: Boolean(sent) } : {}),
      ...(closed_reason ? { closed_reason } : {}),
      ...(superseded_by ? { superseded_by } : {}),
      ...(report ? { report } : {}),
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }
  /** The content with the topic and area where the decision is filed. */
  private filed(row: DecisionRow, content: DecisionPut): DecisionPut {
    const { series } = content;
    const key = series ? `series:${series.key}` : row.id;
    const { topic, area } = this.ports.filed(row.folder, key, content);
    return { ...content, ...(topic && { topic }), ...(area && { area }) };
  }
  save(row: DecisionRow): DecisionRow {
    const next = { ...row, updatedAt: this.now() };
    const prior = this.records.find(next.folder, next.id);
    this.records.save(next);
    this.ports.saved(prior, next);
    this.ports.announce(next.folder, 'decision.changed', [next.id]);
    return next;
  }
  /** A submission that no agent read is replaced or cancelled, so no agent gets it later. */
  drop(row: DecisionRow): boolean {
    const entry = row.value.answer === undefined ? undefined : this.records.entry(row.value.answer);
    if (!entry || entry.read) return false;
    this.records.mark(entry.seq, 'held');
    return true;
  }
  /** An agent now has these entries of one decision. */
  release(row: DecisionRow, entries: StoredEntry[]): DecisionRow {
    let sent = false;
    for (const entry of entries) {
      if (!entry.channel || entry.read) continue;
      this.records.mark(entry.seq, 'read');
      sent ||= entry.seq === row.value.answer && entry.kind === 'answer';
    }
    // Reading does not change the decision itself, so its time of change stays.
    if (!sent || row.value.sent) return row;
    const next = { ...row, value: { ...row.value, sent: true } };
    this.records.save(next);
    this.ports.announce(next.folder, 'decision.changed', [next.id]);
    return next;
  }
}

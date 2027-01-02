import type {
  DatabasePort,
  DecisionCloseReason,
  DecisionEntry,
  DecisionId,
  DecisionPut,
  DecisionState,
  OrderId,
} from '../contracts';

/** What a decision keeps beside its indexed columns. */
export interface DecisionValue {
  content: DecisionPut;
  principal: string;
  /** seq of the current submission of the user. */
  answer?: number;
  /** An agent has read an answer to this version, so nothing takes it back. */
  sent?: boolean;
  closed_reason?: DecisionCloseReason;
  superseded_by?: DecisionId;
  report?: string;
}
export interface DecisionRow {
  id: DecisionId;
  folder: string;
  state: DecisionState;
  revision: number;
  snoozedUntil?: string | undefined;
  createdAt: string;
  updatedAt: string;
  value: DecisionValue;
}
/** An entry with the marks that only the log keeps. */
export type StoredEntry = DecisionEntry & {
  /** Replaced or cancelled before an agent read it, so no agent ever gets it. */
  held?: boolean;
  read?: boolean;
  /** Of an order and its reports: the credentials whose log holds it. */
  principals?: string[];
};
type Columns = Pick<StoredEntry, 'seq' | 'key' | 'time' | 'kind' | 'revision'>;
export type NewEntry = Omit<StoredEntry, 'seq' | 'decision_id' | 'id' | 'key' | 'time'>;

/** What the canvas names a decision by: the decisions of one edition of a series are one item. */
export const refOf = ({ id, value }: DecisionRow): string => {
  const { series } = value.content;
  return series ? `${series.key}#${series.edition}` : id;
};

/** A copy without these fields, which then take no part in the stored JSON. */
export function without<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

interface RawRow {
  id: DecisionId;
  folder: string;
  state: DecisionState;
  revision: number;
  snoozed_until: string | null;
  created_at: string;
  updated_at: string;
  value: string;
  position: number;
}
const row = (raw: RawRow): DecisionRow => ({
  id: raw.id,
  folder: raw.folder,
  state: raw.state,
  revision: raw.revision,
  ...(raw.snoozed_until ? { snoozedUntil: raw.snoozed_until } : {}),
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  value: JSON.parse(raw.value) as DecisionValue,
});

interface RawEntry extends Columns {
  decision_id: DecisionEntry['decision_id'] | null;
  order_id: OrderId | null;
  ordered: string | null;
  value: string;
}
/** What an order says in its entry, beside the marks of the log. */
function orderContent(ordered: string): Pick<StoredEntry, 'by' | 'to' | 'text' | 'items'> {
  const { by, to, text, items } = JSON.parse(ordered) as Required<StoredEntry>;
  return { by, to, text, items };
}
const entry = ({ value, decision_id, order_id, ordered, ...columns }: RawEntry): StoredEntry => ({
  ...(JSON.parse(value) as Partial<StoredEntry>),
  ...columns,
  ...(decision_id && { decision_id }),
  ...(order_id && { id: order_id }),
  ...(columns.kind === 'order' && orderContent(ordered!)),
});
const entryColumns = `e.seq,e.decision_id,e.order_id,
  coalesce(json_extract(d.value,'$.content.key'),e.order_id) AS key,e.time,e.kind,e.revision,e.value,
  o.value AS ordered FROM decision_entries e LEFT JOIN decisions d ON d.id=e.decision_id
  LEFT JOIN orders o ON o.id=e.order_id`;

export interface EntryFilter {
  after: number;
  replyTo?: string | undefined;
  /** Set for an agent, which reads its own decisions, its orders and nothing held back. */
  principal?: string | undefined;
  limit: number;
}

/** The tables of decisions, their log and their senders. */
export class DecisionRecords {
  constructor(private readonly db: DatabasePort) {}
  find(folder: string, id: string): DecisionRow | undefined {
    const found = this.db
      .query('SELECT * FROM decisions WHERE id=? AND folder=?')
      .get(id, folder) as RawRow | null;
    return found ? row(found) : undefined;
  }
  byKey(folder: string, key: string): DecisionRow | undefined {
    const found = this.db
      .query('SELECT * FROM decisions WHERE folder=? AND key=?')
      .get(folder, key) as RawRow | null;
    return found ? row(found) : undefined;
  }
  /** Writes the decision. The columns repeat what queries select by. */
  save(decision: DecisionRow): void {
    const { content } = decision.value;
    this.db
      .query(
        `INSERT INTO decisions(id,folder,key,sender,state,revision,series_key,series_edition,position,
          class,run,snoozed_until,value,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET sender=excluded.sender,state=excluded.state,
          revision=excluded.revision,series_key=excluded.series_key,
          series_edition=excluded.series_edition,position=excluded.position,class=excluded.class,
          run=excluded.run,snoozed_until=excluded.snoozed_until,value=excluded.value,
          updated_at=excluded.updated_at`,
      )
      .run(
        decision.id,
        decision.folder,
        content.key,
        content.sender ?? '',
        decision.state,
        decision.revision,
        content.series?.key ?? null,
        content.series?.edition ?? null,
        content.series?.position ?? null,
        content.class ?? null,
        content.run ?? null,
        decision.snoozedUntil ?? null,
        JSON.stringify(decision.value),
        decision.createdAt,
        decision.updatedAt,
      );
  }
  lastPosition(folder: string, series: string, edition: string): number {
    const { position } = this.db
      .query(
        `SELECT coalesce(max(position),0) AS position FROM decisions
        WHERE folder=? AND series_key=? AND series_edition=?`,
      )
      .get(folder, series, edition) as { position: number };
    return position;
  }
  /** Newest first. The cursor is the row of the last decision of the page before. */
  page(folder: string, states: string[], before: number, limit: number) {
    const filter = states.length ? ` AND state IN (${states.map(() => '?').join(',')})` : '';
    const rows = this.db
      .query(
        `SELECT rowid AS cursor,* FROM decisions WHERE folder=? AND rowid<?${filter}
        ORDER BY rowid DESC LIMIT ?`,
      )
      .all(folder, before, ...states, limit) as (RawRow & { cursor: number })[];
    return rows.map((raw) => ({ cursor: raw.cursor, decision: row(raw) }));
  }
  /** Decisions that wait, and those answered since the given time. */
  recent(folder: string, since: string): DecisionRow[] {
    const rows = this.db
      .query(
        `SELECT * FROM decisions d WHERE folder=? AND (state IN ('open','clarifying','submitted')
          OR (state IN ('answered','done') AND EXISTS (SELECT 1 FROM decision_entries e
            WHERE e.seq=json_extract(d.value,'$.answer') AND e.time>=?)))`,
      )
      .all(folder, since) as RawRow[];
    return rows.map(row);
  }
  /** The topics of decisions with their areas, the last used one last. */
  topics(folder: string): { topic: string; area: string | null }[] {
    return this.db
      .query(
        `SELECT json_extract(value,'$.content.topic') AS topic,
          json_extract(value,'$.content.area') AS area FROM decisions
        WHERE folder=? AND json_type(value,'$.content.topic')='text' ORDER BY updated_at,rowid`,
      )
      .all(folder) as { topic: string; area: string | null }[];
  }

  append(decision: DecisionRow, time: string, value: NewEntry): number {
    const { kind, revision, ...rest } = value;
    this.db
      .query('INSERT INTO decision_entries(decision_id,time,kind,revision,value) VALUES(?,?,?,?,?)')
      .run(decision.id, time, kind, revision, JSON.stringify(rest));
    return (this.db.query('SELECT last_insert_rowid() AS seq').get() as { seq: number }).seq;
  }
  entry(seq: number): StoredEntry | undefined {
    const found = this.db.query(`SELECT ${entryColumns} WHERE e.seq=?`).get(seq) as RawEntry | null;
    return found ? entry(found) : undefined;
  }
  appendOrder(order: OrderId, time: string, value: NewEntry): void {
    const { kind, revision, ...rest } = value;
    this.db
      .query('INSERT INTO decision_entries(order_id,time,kind,revision,value) VALUES(?,?,?,?,?)')
      .run(order, time, kind, revision, JSON.stringify(rest));
  }
  mark(seq: number, mark: 'held' | 'read'): void {
    this.db
      .query(
        `UPDATE decision_entries SET value=json_set(value,'$.${mark}',json('true')) WHERE seq=?`,
      )
      .run(seq);
  }
  entries(folder: string, filter: EntryFilter): StoredEntry[] {
    const conditions = ['coalesce(d.folder,o.folder)=?', 'e.seq>?'];
    const values: (string | number)[] = [folder, filter.after];
    if (filter.replyTo !== undefined) {
      conditions.push(
        "coalesce(json_extract(d.value,'$.content.reply_to'),d.sender,json_extract(o.value,'$.to'))=?",
      );
      values.push(filter.replyTo);
    }
    if (filter.principal !== undefined) {
      conditions.push(
        `(json_extract(d.value,'$.principal')=? OR
          EXISTS (SELECT 1 FROM json_each(e.value,'$.principals') WHERE value=?))`,
        "json_extract(e.value,'$.held') IS NULL",
      );
      values.push(filter.principal, filter.principal);
    }
    const rows = this.db
      .query(`SELECT ${entryColumns} WHERE ${conditions.join(' AND ')} ORDER BY e.seq LIMIT ?`)
      .all(...values, filter.limit) as RawEntry[];
    return rows.map(entry);
  }

  /** Keeps what a sender says about itself. True when that is news. */
  sender(folder: string, principal: string, content: DecisionPut, time: string): boolean {
    const name = content.sender ?? principal;
    const host = content.host ?? '';
    const said = [
      content.reply_to ?? null,
      content.parent ?? null,
      content.group ?? null,
      content.run ?? null,
      content.intent ? JSON.stringify(content.intent) : null,
    ];
    const prior = this.db
      .query(
        `SELECT reply_to,parent,group_name,run,intent FROM senders
        WHERE folder=? AND principal=? AND name=? AND host=?`,
      )
      .get(folder, principal, name, host) as Record<string, string | null> | null;
    this.db
      .query(
        `INSERT INTO senders(folder,principal,name,host,reply_to,parent,group_name,run,intent,
          first_seen,last_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(folder,principal,name,host) DO UPDATE SET reply_to=excluded.reply_to,
          parent=excluded.parent,group_name=excluded.group_name,run=excluded.run,
          intent=excluded.intent,last_seen=excluded.last_seen`,
      )
      .run(folder, principal, name, host, ...said, time, time);
    return !prior || JSON.stringify(Object.values(prior)) !== JSON.stringify(said);
  }
}

import type { DatabasePort, Order, OrderId, OrderState, Recipient } from '../contracts';

/** What an order keeps beside its indexed columns. */
export type OrderValue = Pick<Order, 'by' | 'to' | 'text' | 'items' | 'note'> & {
  /** Who gave it: `user` for the user, else the credential of the sender. */
  principal: string;
};
export interface OrderRow {
  id: OrderId;
  folder: string;
  state: OrderState;
  createdAt: string;
  updatedAt: string;
  value: OrderValue;
}

interface RawRow {
  id: OrderId;
  folder: string;
  state: OrderState;
  value: string;
  created_at: string;
  updated_at: string;
}
const row = (raw: RawRow): OrderRow => ({
  id: raw.id,
  folder: raw.folder,
  state: raw.state,
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  value: JSON.parse(raw.value) as OrderValue,
});

/** The entries of one order in the log that still reach someone. */
const handed = `decision_entries WHERE order_id=? AND kind='order' AND json_extract(value,'$.held') IS NULL`;
/** Whether an order names a value under a field of one of its items. */
const holds = (field: string) =>
  `EXISTS (SELECT 1 FROM json_each(o.value,'$.items') WHERE json_extract(value,'$.${field}')=?)`;

/** The tables of orders and of the names that they can be given to. */
export class OrderRecords {
  constructor(private readonly db: DatabasePort) {}
  find(folder: string, id: string): OrderRow | undefined {
    const found = this.db
      .query('SELECT * FROM orders WHERE id=? AND folder=?')
      .get(id, folder) as RawRow | null;
    return found ? row(found) : undefined;
  }
  save(order: OrderRow): void {
    this.db
      .query(
        `INSERT INTO orders(id,folder,state,value,created_at,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET state=excluded.state,value=excluded.value,
          updated_at=excluded.updated_at`,
      )
      .run(
        order.id,
        order.folder,
        order.state,
        JSON.stringify(order.value),
        order.createdAt,
        order.updatedAt,
      );
  }
  /** Orders that nobody has fetched yet. */
  waiting(folder: string): OrderRow[] {
    const rows = this.db
      .query("SELECT * FROM orders WHERE folder=? AND state='sent' ORDER BY created_at,rowid")
      .all(folder) as RawRow[];
    return rows.map(row);
  }
  /** The credentials that an order was handed to, with the seq of its entry for each. */
  routed(id: string): Map<string, number[]> {
    const rows = this.db
      .query(`SELECT seq,value FROM ${handed}`)
      .all(id) as { seq: number; value: string }[];
    const found = new Map<string, number[]>();
    for (const { seq, value } of rows)
      for (const principal of (JSON.parse(value) as { principals: string[] }).principals)
        found.set(principal, [...(found.get(principal) ?? []), seq]);
    return found;
  }
  /** Nobody who has not read it gets it any more. */
  hold(id: string): void {
    this.db
      .query(
        `UPDATE decision_entries SET value=json_set(value,'$.held',json('true')) WHERE order_id=?`,
      )
      .run(id);
  }
  /** The order that an item went out with last. A withdrawn one counts no more. */
  latest(folder: string, ref: string): OrderRow | undefined {
    const found = this.db
      .query(
        `SELECT * FROM orders o WHERE folder=? AND state<>'withdrawn' AND ${holds('ref')}
        ORDER BY created_at DESC,rowid DESC LIMIT 1`,
      )
      .get(folder, ref) as RawRow | null;
    return found ? row(found) : undefined;
  }
  /**
   * Whether an order that was handed to a credential holds this file. One that a sender gave opens
   * only a file that the sender itself may read.
   */
  grants(folder: string, principal: string, file: { id: string; owner: string }): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM orders o JOIN decision_entries e ON e.order_id=o.id
        WHERE o.folder=? AND o.state<>'withdrawn' AND e.kind='order'
          AND json_extract(o.value,'$.principal') IN ('user',?) AND ${holds('file_id')}
          AND EXISTS (SELECT 1 FROM json_each(e.value,'$.principals') WHERE value=?)`,
      )
      .get(folder, file.owner, file.id, principal);
  }
  /** Whether an order that still counts names the ID. */
  mentions(folder: string, id: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM orders WHERE folder=? AND state<>'withdrawn' AND instr(value,?)>0")
      .get(folder, id);
  }

  replaceRecipients(folder: string, principal: string, list: Recipient[], time: string): void {
    this.db.query('DELETE FROM recipients WHERE folder=? AND principal=?').run(folder, principal);
    for (const { name, area, label } of list)
      this.db
        .query(
          `INSERT OR REPLACE INTO recipients(folder,principal,name,area,label,updated_at)
          VALUES(?,?,?,?,?,?)`,
        )
        .run(folder, principal, name, area ?? null, label ?? null, time);
  }
  /** The listed names of one credential, or of all of them, by area and name. */
  recipients(folder: string, principal?: string): Recipient[] {
    const rows = this.db
      .query(
        `SELECT name, max(area) AS area, max(label) AS label FROM recipients
        WHERE folder=?1 AND (?2 IS NULL OR principal=?2) GROUP BY name
        ORDER BY max(area) IS NULL, max(area), name`,
      )
      .all(folder, principal ?? null) as {
      name: string;
      area: string | null;
      label: string | null;
    }[];
    return rows.map(({ name, area, label }) => ({
      name,
      ...(area && { area }),
      ...(label && { label }),
    }));
  }
  /** The names that senders answer to. */
  senderNames(folder: string): string[] {
    const rows = this.db
      .query(
        'SELECT DISTINCT coalesce(reply_to,name) AS name FROM senders WHERE folder=? ORDER BY 1',
      )
      .all(folder) as { name: string }[];
    return rows.map(({ name }) => name);
  }
  /** Who an order to this name reaches: who lists it, else who answered to it as a sender. */
  owners(folder: string, name: string): string[] {
    const of = (sql: string) =>
      (this.db.query(sql).all(folder, name) as { principal: string }[]).map(
        ({ principal }) => principal,
      );
    const listed = of('SELECT principal FROM recipients WHERE folder=?1 AND name=?2');
    if (listed.length) return listed;
    return of(
      'SELECT DISTINCT principal FROM senders WHERE folder=?1 AND (reply_to=?2 OR name=?2)',
    );
  }
}

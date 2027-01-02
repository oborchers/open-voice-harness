import {
  InputError,
  type CanvasSent,
  type DecisionReport,
  type Order,
  type OrderId,
  type OrderItem,
  type OrderState,
  type Recipient,
} from '../contracts';
import { Conflict } from '../kernel-errors';
import { DecisionMissing, type DecisionStorage } from './base';
import { OrderRecords, type OrderRow } from './order-records';
import type { StoredEntry } from './records';
import { stable } from './rules';

/** Who gives or withdraws an order. */
export interface Orderer {
  principal: string;
  name: string;
  user: boolean;
}
/** A thing of an order as the canvas names it. */
type OrderedThing = Pick<OrderItem, 'ref' | 'kind' | 'title' | 'number'>;
export interface OrderRequest {
  to: string;
  text: string;
  items: OrderedThing[];
}

const unreached = (to: string) =>
  `No one reaches "${to}" yet. The order waits until a sender reports that name.`;

/** The state that a report leads to, from those that it fits. */
const reports: Partial<Record<DecisionReport['kind'], { to: OrderState; from: OrderState[] }>> = {
  confirmed: { to: 'arrived', from: ['sent', 'picked_up', 'arrived'] },
  done: { to: 'done', from: ['sent', 'picked_up', 'arrived', 'done'] },
  failed: { to: 'failed', from: ['sent', 'picked_up', 'arrived', 'failed'] },
};

const view = ({ id, state, createdAt, updatedAt, value }: OrderRow, hint?: string): Order => {
  const { by, to, text, items, note } = value;
  return {
    id,
    by,
    to,
    text,
    items,
    ...(note && { note }),
    state,
    created_at: createdAt,
    updated_at: updatedAt,
    ...(hint && { hint }),
  };
};

/**
 * Orders: the user or a sender gives things to a name with one instruction. They share the log of
 * the decisions, so that a recipient fetches and confirms them the same way.
 */
export class Orders {
  private readonly orders: OrderRecords;
  constructor(private readonly storage: DecisionStorage) {
    this.orders = new OrderRecords(storage.ports.db);
  }

  give(folder: string, by: Orderer, { to, text, items }: OrderRequest): Order {
    const name = to.trim();
    if (!name) throw new InputError('send needs to');
    const { ports } = this.storage;
    return ports.transaction(() => {
      const now = this.storage.now();
      const order: OrderRow = {
        id: ports.ids.next('ord') as OrderId,
        folder,
        state: 'sent',
        createdAt: now,
        updatedAt: now,
        value: {
          by: by.user ? 'user' : claimed(by.name),
          principal: by.user ? 'user' : by.principal,
          to: name,
          text,
          items: items.map((item) => ({ ...item, ...ports.describe(folder, item.ref) })),
        },
      };
      this.orders.save(order);
      const principals = this.orders.owners(folder, name);
      this.hand(order, principals);
      this.announce(order);
      return view(order, principals.length ? undefined : unreached(name));
    });
  }

  /** Takes an order back, which works until its recipient has fetched it. */
  withdraw(folder: string, by: Orderer, id: string): Order {
    return this.storage.ports.transaction(() => {
      const order = this.orders.find(folder, id);
      if (!order || !(by.user || order.value.principal === by.principal)) throw missing();
      if (order.state === 'withdrawn') return view(order);
      if (order.state !== 'sent')
        throw new Conflict(`${order.value.to} already has the order, so it cannot be taken back`);
      this.orders.hold(order.id);
      return view(this.change(order, 'withdrawn'));
    });
  }

  /** A recipient read these entries of the log, so it has fetched their orders. */
  pickedUp(folder: string, principal: string, entries: StoredEntry[]): void {
    for (const entry of entries) {
      if (entry.kind !== 'order' || entry.read || !entry.principals?.includes(principal)) continue;
      this.storage.records.mark(entry.seq, 'read');
      const order = this.orders.find(folder, entry.id!);
      if (order?.state === 'sent') this.change(order, 'picked_up');
    }
  }

  /** What a recipient says happened with an order. */
  report(folder: string, id: string, input: DecisionReport, principal: string): Order {
    const work = () =>
      this.storage.ports.transaction(() => this.apply(folder, id, input, principal));
    if (!input.request_id) return work();
    const scope = `order:report:${principal}:${folder}`;
    return this.storage.ports.once(scope, input.request_id, stable({ id, input }), work);
  }

  private apply(folder: string, id: string, input: DecisionReport, principal: string): Order {
    const order = this.orders.find(folder, id);
    const seqs = order && this.orders.routed(order.id).get(principal);
    if (!order || !seqs) throw missing();
    const change = reports[input.kind];
    if (!change) throw new Conflict('An order takes confirmed, done or failed');
    if (!seqs.includes(input.entry ?? 0) || input.revision !== 1)
      throw new Conflict('Name the seq of the order as entry and revision 1');
    if (!change.from.includes(order.state))
      throw new Conflict(`${input.kind} does not fit an order that is ${order.state}`);
    if (change.to === order.state) return view(order);
    const { text } = input;
    const { principal: giver } = order.value;
    this.storage.records.appendOrder(order.id, this.storage.now(), {
      kind: input.kind,
      revision: 1,
      entry: input.entry!,
      ...(text && { text }),
      // The one who gave it reads what became of it, as a sender reads its own decisions.
      principals: [...new Set([principal, ...(giver === 'user' ? [] : [giver])])],
    });
    // Whoever reports on an order has it.
    for (const seq of seqs) this.storage.records.mark(seq, 'read');
    const noted = change.to !== 'arrived' && text ? { note: text } : {};
    return view(this.change({ ...order, value: { ...order.value, ...noted } }, change.to));
  }

  /**
   * Hands every waiting order to whoever its name reaches now: to a new owner, and no more to one
   * that has given the name up.
   */
  reroute(folder: string): void {
    this.storage.ports.transaction(() => {
      for (const order of this.orders.waiting(folder)) {
        const owners = this.orders.owners(folder, order.value.to);
        const routed = this.orders.routed(order.id);
        const stale = [...routed.keys()].some((one) => !owners.includes(one));
        const fresh = owners.filter((one) => !routed.has(one));
        if (!stale && !fresh.length) continue;
        if (stale) this.orders.hold(order.id);
        // A new entry, because a recipient may have read past the first one.
        const next = stale ? owners : fresh;
        if (next.length) this.hand(order, next);
        this.announce(order);
      }
    });
  }

  private hand(order: OrderRow, principals: string[]): void {
    this.storage.records.appendOrder(order.id, this.storage.now(), {
      kind: 'order',
      revision: 1,
      principals,
    });
  }

  private change(order: OrderRow, state: OrderState): OrderRow {
    const next = { ...order, state, updatedAt: this.storage.now() };
    this.orders.save(next);
    this.announce(next);
    return next;
  }

  private announce({ folder, id, value }: OrderRow): void {
    this.storage.ports.announce(folder, 'decision.changed', [id]);
    this.storage.ports.sent(
      folder,
      value.items.map(({ ref }) => ref),
    );
  }

  /** Where an item went with the last order that names it. */
  latest(folder: string, ref: string): CanvasSent | undefined {
    const order = this.orders.latest(folder, ref);
    if (!order) return;
    const { to, note } = order.value;
    const { id, state, updatedAt } = order;
    return { order: id, to, state, time: updatedAt, ...(note && { note }) };
  }

  /** Whether an order lets a credential read a file that `owner` uploaded. */
  grants(folder: string, principal: string, file: { id: string; owner: string }): boolean {
    return this.orders.grants(folder, principal, file);
  }

  /** Replaces the names that orders reach through a credential. */
  setRecipients(folder: string, principal: string, list: Recipient[]): Recipient[] {
    const { ports } = this.storage;
    return ports.transaction(() => {
      this.orders.replaceRecipients(folder, principal, list, this.storage.now());
      ports.announce(folder, 'senders.changed', []);
      this.reroute(folder);
      return this.orders.recipients(folder, principal);
    });
  }

  /** Who the user can give an order to: every listed name, then senders that nobody lists. */
  recipients(folder: string, principal?: string): Recipient[] {
    const listed = this.orders.recipients(folder, principal);
    if (principal !== undefined) return listed;
    const names = new Set(listed.map(({ name }) => name));
    const senders = this.orders.senderNames(folder).filter((name) => !names.has(name));
    return [...listed, ...senders.map((name) => ({ name }))];
  }
}

/** The name that a sender reports. Only the user is `user`, whatever a sender calls itself. */
const claimed = (name: string): string =>
  name.trim().toLowerCase() === 'user' ? `sender "${name}"` : name;

function missing(): DecisionMissing {
  return new DecisionMissing('Order not found');
}

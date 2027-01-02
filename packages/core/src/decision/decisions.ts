import {
  InvalidInput,
  type Decision,
  type DecisionAnswer,
  type DecisionEntries,
  type DecisionList,
  type DecisionPut,
  type DecisionPutResult,
  type DecisionReport,
  type DecisionState,
  type DecisionTopic,
} from '../contracts';
import { answerDecision } from './answer';
import { DecisionStorage, publicEntry, type Author, type DecisionPorts, type Reader } from './base';
import { inUse, putDecision } from './put';
import { Orders } from './orders';
import type { StoredEntry } from './records';
import { reportDecision } from './report';

/** Entries and decisions are read in packets of this size. */
const page = 100;

export interface EntryQuery {
  after?: number | undefined;
  reply_to?: string | undefined;
}

/** The decisions of working folders: asked by senders, answered only by the user. */
export class Decisions {
  private readonly storage: DecisionStorage;
  readonly orders: Orders;
  constructor(ports: DecisionPorts) {
    this.storage = new DecisionStorage(ports);
    this.orders = new Orders(this.storage);
  }
  put(folder: string, input: DecisionPut, author: Author): DecisionPutResult {
    const result = putDecision(this.storage, folder, input, author);
    // A sender that is new under a name gets the orders that wait for it.
    this.orders.reroute(folder, author.principal);
    return result;
  }
  /** The topics in use in the working folder, the closest name first. */
  topics(folder: string, name: string): DecisionTopic[] {
    return inUse(this.storage, folder, name);
  }
  /** How the user answered: by hand on a screen or by voice. */
  answer(
    folder: string,
    id: string,
    input: DecisionAnswer,
    channel: 'hand' | 'voice' = 'hand',
  ): Decision {
    return answerDecision(this.storage, folder, id, input, channel);
  }
  report(folder: string, id: string, input: DecisionReport, author: Author): Decision {
    return reportDecision(this.storage, folder, id, input, author);
  }
  get(folder: string, id: string, reader: Reader = {}): Decision {
    const { storage } = this;
    return storage.ports.transaction(() => {
      const row = storage.require(folder, id, reader.principal);
      const { answer } = row.value;
      const entry = answer === undefined ? undefined : storage.records.entry(answer);
      const sends = reader.principal !== undefined && entry;
      return storage.view(sends ? storage.release(row, [entry]) : row);
    });
  }
  /** The log after a seq. Reading it as an agent sends the answers on. */
  entries(folder: string, query: EntryQuery, reader: Reader = {}): DecisionEntries {
    const { storage } = this;
    const after = query.after ?? 0;
    return storage.ports.transaction(() => {
      const found = storage.records.entries(folder, {
        after,
        replyTo: query.reply_to,
        principal: reader.principal,
        limit: page + 1,
      });
      const entries = found.slice(0, page);
      if (reader.principal !== undefined) {
        this.send(folder, entries);
        this.orders.pickedUp(folder, reader.principal, entries);
      }
      return {
        entries: entries.map(publicEntry),
        after: entries.at(-1)?.seq ?? after,
        more: found.length > page,
      };
    });
  }
  private send(folder: string, entries: StoredEntry[]): void {
    for (const id of new Set(entries.flatMap((entry) => entry.decision_id ?? [])))
      this.storage.release(
        this.storage.require(folder, id),
        entries.filter((entry) => entry.decision_id === id),
      );
  }
  /** Every decision of the folder for the user, newest first. */
  list(folder: string, states: DecisionState[] = [], cursor?: string): DecisionList {
    const before = cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(cursor);
    if (!Number.isSafeInteger(before) || before < 1)
      throw new InvalidInput('Invalid cursor: field cursor must come from an earlier answer');
    const { storage } = this;
    return storage.ports.transaction(() => {
      const found = storage.records.page(folder, states, before, page + 1);
      const shown = found.slice(0, page);
      return {
        decisions: shown.map(({ decision }) => storage.view(decision)),
        ...(found.length > page ? { next: String(shown.at(-1)!.cursor) } : {}),
      };
    });
  }
}

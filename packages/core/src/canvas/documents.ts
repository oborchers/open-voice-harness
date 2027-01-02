import {
  correction,
  InvalidInput,
  parseId,
  refiled,
  type Clock,
  type DatabasePort,
  type DecisionTopic,
  type Document,
  type DocumentDecision,
  type DocumentFinish,
  type DocumentList,
  type DocumentPut,
  type DocumentPutResult,
  type DocumentRead,
  type Filed,
  type Identity,
} from '../contracts';
import { stable, type Author, type Reader } from '../decision';
import { Conflict } from '../kernel-errors';
import { DocumentRecords, type DocumentRow, type DocumentValue } from './document-records';

const page = 100;

export interface DocumentPorts {
  db: DatabasePort;
  clock: Clock;
  ids: Identity;
  transaction<T>(work: () => T): T;
  /** Runs the work once for a key and returns the first result to a repeat. */
  once<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  announce(folder: string, refs: string[]): void;
  /** The number of what a reference names on the canvas. */
  number(folder: string, ref: string): number | undefined;
  /** Tells of a new issue and of the one that it replaces. */
  published(sheet: PublishedSheet, replaced: string | undefined): void;
  /** Tells of new content of an issue, which may stand in another topic. */
  revised(folder: string, sender: { principal: string; name: string }, id: string): void;
  /** Takes a reference off the canvas for good. */
  release(folder: string, ref: string): void;
  /** Whether a decision of this sender names the sheet. */
  named(folder: string, principal: string, id: string): boolean;
  /** What a dec_ ID or a decision key names now. */
  decision(folder: string, ref: string): Omit<DocumentDecision, 'ref'> | undefined;
  /** The topics in use in the working folder, the closest name first. */
  topics(folder: string, name: string): DecisionTopic[];
  /** The topic and area of a thing as filed by hand, given what its sender says. */
  filed(folder: string, key: string, sent: Filed): Filed;
}

/** A new issue and who published it. */
export interface PublishedSheet {
  folder: string;
  id: string;
  principal: string;
  sender: string;
  /** It never shows on its own. */
  basis: boolean;
}

/** The heading of a sheet that names none. */
const firstLine = (text: string): string =>
  text
    .trim()
    .split('\n')[0]!
    .replace(/^[#>*\-\s]+/, '')
    .slice(0, 200) || 'Sheet';

export class DocumentMissing extends Error {
  constructor() {
    super('Document not found');
  }
}

/** Sheets of a series that belong to the working folder, not to a conversation. */
export class Documents {
  private readonly records: DocumentRecords;
  constructor(private readonly ports: DocumentPorts) {
    this.records = new DocumentRecords(ports.db);
  }

  /**
   * Publishes an issue. A new edition replaces the current one of its series. A sheet without a
   * series is a series of its own.
   */
  put(folder: string, input: DocumentPut, author: Author): DocumentPutResult {
    const work = () => this.ports.transaction(() => this.store(folder, input, author));
    if (!input.request_id) return work();
    const scope = `document:put:${author.principal}:${folder}`;
    return this.ports.once(scope, input.request_id, stable(input), work);
  }

  /** Finishes exactly this issue, so a late call never takes a newer one away. */
  finish(folder: string, input: DocumentFinish, reader: Reader = {}): Document {
    const { id, series, edition } = input;
    // A series alone would let a late call end an issue that the caller has not seen.
    if (!id && (series === undefined || edition === undefined))
      throw new InvalidInput('Name the id, or series and edition');
    const work = () =>
      this.ports.transaction(() => {
        const row = id
          ? this.records.find(folder, id)
          : this.records.issue(folder, series!, edition!);
        const found = this.own(row, reader);
        if (
          (series ?? found.series) !== found.series ||
          (edition ?? found.edition) !== found.edition
        )
          throw new Conflict('The ID belongs to another issue');
        if (found.state !== 'current') return this.view(found, reader);
        const finished = this.save({ ...found, state: 'finished' });
        this.ports.release(folder, finished.id);
        return this.view(finished, reader);
      });
    if (!input.request_id) return work();
    const scope = `document:finish:${reader.principal ?? ''}:${folder}`;
    return this.ports.once(scope, input.request_id, stable(input), work);
  }

  get(folder: string, id: string, reader: Reader = {}): Document {
    return this.ports.transaction(() =>
      this.view(this.own(this.records.find(folder, id), reader), reader),
    );
  }

  list(folder: string, query: Omit<DocumentRead, 'id'>, reader: Reader = {}): DocumentList {
    const before = query.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(query.cursor);
    if (!Number.isSafeInteger(before) || before < 1)
      throw new InvalidInput('Invalid cursor: field cursor must come from an earlier answer');
    if (query.edition !== undefined && query.series === undefined)
      throw new InvalidInput('edition needs series');
    return this.ports.transaction(() => {
      const found = this.records.page(folder, {
        series: query.series,
        edition: query.edition,
        principal: reader.principal,
        before,
        limit: page + 1,
      });
      const shown = found.slice(0, page);
      return {
        documents: shown.map(({ document }) => this.view(document, reader)),
        ...(found.length > page ? { next: String(shown.at(-1)!.cursor) } : {}),
      };
    });
  }

  /** A sender reads and finishes only what it published. */
  private own(row: DocumentRow | undefined, { principal }: Reader): DocumentRow {
    if (!row || (principal !== undefined && row.value.principal !== principal))
      throw new DocumentMissing();
    return row;
  }

  private store(folder: string, input: DocumentPut, author: Author): DocumentPutResult {
    const id = parseId('doc', this.ports.ids.next('doc'));
    const { series = id, edition = id, sender, ...content } = input;
    // The key of a retry is no part of the document.
    delete content.request_id;
    const value = {
      ...content,
      title: content.title ?? input.series ?? firstLine(content.text),
      sender: sender ?? author.name,
      principal: author.principal,
    };
    const newest = this.records.newest(folder, series);
    if (newest && newest.value.principal !== author.principal)
      throw new Conflict('Another sender uses this series');
    const topics = this.ports.topics(folder, content.topic ?? value.title);
    const prior = this.records.issue(folder, series, edition);
    const row = prior
      ? this.revise(prior, value)
      : this.publish(folder, { id, series, edition }, value, newest);
    const document = this.view(row, author);
    const hint = refiled(value, document) ? correction(document) : undefined;
    return { document, topics, ...(hint && { hint }) };
  }

  /** The same issue again. A finished or replaced one opens nothing. */
  private revise(prior: DocumentRow, value: DocumentValue): DocumentRow {
    if (stable(value) === stable(prior.value)) return prior;
    if (prior.state !== 'current')
      throw new Conflict(`This issue is ${prior.state}. Publish a new edition`);
    if (value.basis) this.ports.release(prior.folder, prior.id);
    const next = this.save({ ...prior, revision: prior.revision + 1, value });
    const { principal, sender } = value;
    this.ports.revised(prior.folder, { principal, name: sender }, prior.id);
    return next;
  }

  /** Only the newest issue of a series can be current. */
  private publish(
    folder: string,
    issue: Pick<DocumentRow, 'id' | 'series' | 'edition'>,
    value: DocumentValue,
    before: DocumentRow | undefined,
  ): DocumentRow {
    const replaced = before?.state === 'current' ? before : undefined;
    if (replaced) this.save({ ...replaced, state: 'superseded' });
    const now = this.ports.clock.now();
    const row = this.save({
      folder,
      ...issue,
      state: 'current',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      value,
    });
    const { principal, sender, basis = false } = value;
    this.ports.published({ folder, id: row.id, principal, sender, basis }, replaced?.id);
    return row;
  }

  private save(row: DocumentRow): DocumentRow {
    const next = { ...row, updatedAt: this.ports.clock.now() };
    this.records.save(next);
    this.ports.announce(next.folder, [next.id]);
    return next;
  }

  /** The user also gets what refs name, as it stands now. */
  private view(row: DocumentRow, { principal }: Reader): Document {
    const { title, text, refs = [], sender } = row.value;
    const { topic, area } = this.ports.filed(row.folder, `sheet:${row.series}`, row.value);
    const number = this.ports.number(row.folder, row.id);
    const basis = row.value.basis || this.ports.named(row.folder, row.value.principal, row.id);
    const decisions = refs.map((ref) => ({ ref, ...this.ports.decision(row.folder, ref) }));
    return {
      id: row.id,
      series: row.series,
      edition: row.edition,
      state: row.state,
      revision: row.revision,
      title,
      text,
      refs,
      ...(topic ? { topic } : {}),
      ...(area ? { area } : {}),
      ...(basis ? { basis } : {}),
      sender,
      ...(number ? { number } : {}),
      ...(principal === undefined && decisions.length ? { decisions } : {}),
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }
}

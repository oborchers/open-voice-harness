import type { DatabasePort, DocumentId, DocumentPut, DocumentState } from '../contracts';

/** What a document keeps beside its indexed columns. */
export type DocumentValue = Omit<
  DocumentPut,
  'series' | 'edition' | 'title' | 'request_id' | 'sender'
> & {
  title: string;
  sender: string;
  principal: string;
};
export interface DocumentRow {
  id: DocumentId;
  folder: string;
  series: string;
  edition: string;
  state: DocumentState;
  revision: number;
  createdAt: string;
  updatedAt: string;
  value: DocumentValue;
}
export interface DocumentFilter {
  series?: string | undefined;
  edition?: string | undefined;
  /** Set for a sender, which reads its own documents. */
  principal?: string | undefined;
  /** The row of the last document of the page before. */
  before: number;
  limit: number;
}

interface RawRow {
  cursor: number;
  id: DocumentId;
  folder: string;
  series: string;
  edition: string;
  state: DocumentState;
  revision: number;
  created_at: string;
  updated_at: string;
  value: string;
}
const row = (raw: RawRow): DocumentRow => ({
  id: raw.id,
  folder: raw.folder,
  series: raw.series,
  edition: raw.edition,
  state: raw.state,
  revision: raw.revision,
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  value: JSON.parse(raw.value) as DocumentValue,
});
const select = 'SELECT rowid AS cursor,* FROM documents WHERE folder=?';

/** The table of documents. */
export class DocumentRecords {
  constructor(private readonly db: DatabasePort) {}
  private one(sql: string, ...values: string[]): DocumentRow | undefined {
    const found = this.db.query(sql).get(...values) as RawRow | null;
    return found ? row(found) : undefined;
  }
  find(folder: string, id: string): DocumentRow | undefined {
    return this.one(`${select} AND id=?`, folder, id);
  }
  issue(folder: string, series: string, edition: string): DocumentRow | undefined {
    return this.one(`${select} AND series=? AND edition=?`, folder, series, edition);
  }
  /** The issue of a series that was published last. */
  newest(folder: string, series: string): DocumentRow | undefined {
    return this.one(`${select} AND series=? ORDER BY rowid DESC LIMIT 1`, folder, series);
  }
  save(next: DocumentRow): void {
    this.db
      .query(
        `INSERT INTO documents(id,folder,series,edition,state,revision,value,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,
        revision=excluded.revision,value=excluded.value,updated_at=excluded.updated_at`,
      )
      .run(
        next.id,
        next.folder,
        next.series,
        next.edition,
        next.state,
        next.revision,
        JSON.stringify(next.value),
        next.createdAt,
        next.updatedAt,
      );
  }
  /**
   * Newest first. Without a series every current document. With one its newest issue, or the named
   * one, in any state.
   */
  page(folder: string, filter: DocumentFilter) {
    const { series, edition, principal, before, limit } = filter;
    const conditions = ['rowid<?'];
    const values: (string | number)[] = [folder, before];
    if (series === undefined) conditions.push("state='current'");
    else {
      conditions.push('series=?');
      values.push(series);
      conditions.push(
        edition === undefined
          ? 'rowid=(SELECT max(rowid) FROM documents n WHERE n.folder=documents.folder AND n.series=documents.series)'
          : 'edition=?',
      );
      if (edition !== undefined) values.push(edition);
    }
    if (principal !== undefined) {
      conditions.push("json_extract(value,'$.principal')=?");
      values.push(principal);
    }
    const rows = this.db
      .query(`${select} AND ${conditions.join(' AND ')} ORDER BY rowid DESC LIMIT ?`)
      .all(...values, limit) as RawRow[];
    return rows.map((raw) => ({ cursor: raw.cursor, document: row(raw) }));
  }
  /** The topics of documents with their areas, the last used one last. */
  topics(folder: string): { topic: string; area: string | null }[] {
    return this.db
      .query(
        `SELECT json_extract(value,'$.topic') AS topic,json_extract(value,'$.area') AS area
        FROM documents WHERE folder=? AND json_type(value,'$.topic')='text'
        ORDER BY updated_at,rowid`,
      )
      .all(folder) as { topic: string; area: string | null }[];
  }
}

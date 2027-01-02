import type { DatabasePort, DecisionId, DecisionState } from '../contracts';
import type { CanvasSubject } from '../canvas';
import type { FolderFiles } from './order-things';

const windows: Record<string, string> = { inbox: 'Inbox', sessions: 'Sessions' };

/** Whether a decision in this state still asks the user for something. */
export const waits = (state: DecisionState): boolean => state === 'open' || state === 'clarifying';

type Row = {
  title: string | null;
  sender: string | null;
  topic?: string | null;
  area?: string | null;
  settled?: number;
  /** What a correction of the topic is kept under, where it is not the reference. */
  filed?: string;
};
const subject = (
  kind: CanvasSubject['kind'],
  ref: string,
  row: Row | null,
): CanvasSubject | undefined => {
  if (!row) return;
  const { title, sender, topic, area, settled, filed = ref } = row;
  return {
    key: filed,
    kind,
    title: title ?? '',
    ...(sender && { sender }),
    ...(topic && { topic }),
    ...(area && { area }),
    ...(settled && { settled: true }),
  };
};

const queries = {
  art_: {
    kind: 'artifact',
    sql: `SELECT json_extract(r.value,'$.data.title') AS title,
        json_extract(r.value,'$.data.topic') AS topic,
        coalesce(json_extract(r.value,'$.data.received.sender'),
          json_extract(r.value,'$.data.changedBy.name')) AS sender
      FROM records r JOIN sessions s ON s.id=r.session_id WHERE s.folder=?1 AND r.id=?2`,
  },
  dec_: {
    kind: 'decision',
    sql: `SELECT json_extract(value,'$.content.question') AS title, sender,
        json_extract(value,'$.content.topic') AS topic,
        json_extract(value,'$.content.area') AS area,
        state NOT IN ('open','clarifying') AS settled
      FROM decisions WHERE folder=?1 AND id=?2`,
  },
  doc_: {
    kind: 'document',
    sql: `SELECT json_extract(value,'$.title') AS title, json_extract(value,'$.sender') AS sender,
        json_extract(value,'$.topic') AS topic, json_extract(value,'$.area') AS area,
        'sheet:' || series AS filed
      FROM documents WHERE folder=?1 AND id=?2 AND state='current'`,
  },
} as const;

const ofSeries = `folder=?1 AND series_key || coalesce('#' || series_edition,'')=?2`;

// The first decision with a topic says where the series stands, so that an answer moves nothing.
const series = `SELECT json_extract(value,'$.content.series.title') AS title, sender,
    'series:' || series_key AS filed,
    json_extract(placing.named,'$.topic') AS topic, json_extract(placing.named,'$.area') AS area,
    NOT EXISTS (SELECT 1 FROM decisions WHERE ${ofSeries} AND state IN ('open','clarifying'))
      AS settled
  FROM decisions LEFT JOIN (SELECT json_extract(value,'$.content') AS named FROM decisions
    WHERE ${ofSeries} AND json_type(value,'$.content.topic')='text' ORDER BY rowid LIMIT 1) AS placing
  WHERE ${ofSeries} ORDER BY updated_at DESC LIMIT 1`;

/** The topics of decisions and sheets with their areas, in the order in which they were made. */
export function folderTopics(db: DatabasePort, folder: string) {
  return db
    .query(
      `SELECT topic, area FROM (
        SELECT json_extract(value,'$.content.topic') AS topic,
          json_extract(value,'$.content.area') AS area, created_at, rowid AS n
          FROM decisions WHERE folder=?1
        UNION ALL SELECT json_extract(value,'$.topic'), json_extract(value,'$.area'),
          created_at, rowid FROM documents WHERE folder=?1)
      WHERE topic IS NOT NULL ORDER BY created_at, n`,
    )
    .all(folder) as { topic: string; area: string | null }[];
}

/** What a dec_ ID or a decision key names, as a document shows it beside its text. */
export function decisionLine(db: DatabasePort, folder: string, ref: string) {
  const column = ref.startsWith('dec_') ? 'id' : 'key';
  const found = db
    .query(
      `SELECT id,state,json_extract(value,'$.content.question') AS question
      FROM decisions WHERE folder=? AND ${column}=?`,
    )
    .get(folder, ref) as { id: DecisionId; state: DecisionState; question: string } | null;
  return found ?? undefined;
}

function ofFile(files: FolderFiles, id: string): CanvasSubject | undefined {
  const file = files(id);
  if (!file) return;
  const { name, principal, sender, topic, area } = file;
  return subject('file', id, {
    title: name,
    sender: principal === 'user' ? null : sender,
    topic: topic ?? null,
    area: area ?? null,
  });
}

/**
 * What a reference of the canvas names: a fixed window, a text, a decision, a sheet, a series or a
 * file that belongs to no conversation.
 */
export function canvasSubject(
  { db, file }: { db: DatabasePort; file: FolderFiles },
  folder: string,
  ref: string,
): CanvasSubject | undefined {
  if (Object.hasOwn(windows, ref)) return { kind: 'window', title: windows[ref]! };
  if (ref.startsWith('upl_')) return ofFile(file, ref);
  const known = queries[ref.slice(0, 4) as keyof typeof queries];
  const { kind, sql } = known ?? { kind: 'series' as const, sql: series };
  return subject(kind, ref, db.query(sql).get(folder, ref) as Row | null);
}

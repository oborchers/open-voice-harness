import type { DatabasePort, DecisionId, DecisionState } from '../contracts';
import type { CanvasSubject } from '../canvas';

const windows: Record<string, string> = { inbox: 'Inbox', sessions: 'Sessions' };

type Row = { title: string | null; sender: string | null };
const subject = (kind: CanvasSubject['kind'], row: Row | null): CanvasSubject | undefined =>
  row ? { kind, title: row.title ?? '', ...(row.sender && { sender: row.sender }) } : undefined;

const queries = {
  art_: {
    kind: 'artifact',
    sql: `SELECT json_extract(r.value,'$.data.title') AS title,
        coalesce(json_extract(r.value,'$.data.received.sender'),
          json_extract(r.value,'$.data.changedBy.name')) AS sender
      FROM records r JOIN sessions s ON s.id=r.session_id WHERE s.folder=?1 AND r.id=?2`,
  },
  dec_: {
    kind: 'decision',
    sql: `SELECT json_extract(value,'$.content.question') AS title, sender
      FROM decisions WHERE folder=?1 AND id=?2`,
  },
  doc_: {
    kind: 'document',
    sql: `SELECT coalesce(json_extract(value,'$.title'),series) AS title,
        json_extract(value,'$.sender') AS sender
      FROM documents WHERE folder=?1 AND id=?2`,
  },
} as const;

const series = `SELECT json_extract(value,'$.content.series.title') AS title, sender
  FROM decisions WHERE folder=?1 AND series_key || coalesce('#' || series_edition,'')=?2
  ORDER BY updated_at DESC LIMIT 1`;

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

/** What a reference of the canvas names: a fixed window, a text, a decision, a sheet or a series. */
export function canvasSubject(
  db: DatabasePort,
  folder: string,
  ref: string,
): CanvasSubject | undefined {
  if (Object.hasOwn(windows, ref)) return { kind: 'window', title: windows[ref]! };
  const known = queries[ref.slice(0, 4) as keyof typeof queries];
  const { kind, sql } = known ?? { kind: 'series' as const, sql: series };
  return subject(kind, db.query(sql).get(folder, ref) as Row | null);
}

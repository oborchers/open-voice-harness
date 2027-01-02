import type { Artifact, AttachmentId, DatabasePort, OrderItem } from '../contracts';

/** A file of the working folder that belongs to no conversation, as far as the core knows it. */
interface FolderFile {
  name: string;
  mediaType: string;
  size: number;
  /** The credential that uploaded it, `user` for one that the user dropped. */
  principal: string;
  sender: string;
  topic?: string | undefined;
  area?: string | undefined;
}
export type FolderFiles = (id: string) => FolderFile | undefined;

/** The text of a sheet, or the wording of a question, that an order takes along. */
const wording = {
  doc_: "SELECT json_extract(value,'$.text') AS text FROM documents WHERE folder=? AND id=?",
  dec_: "SELECT json_extract(value,'$.content.question') AS text FROM decisions WHERE folder=? AND id=?",
} as const;

function ofArtifact(artifact: Artifact | undefined, ref: string): Partial<OrderItem> {
  const file = artifact?.data.file;
  const content = { artifact_id: ref as Artifact['id'] };
  if (!artifact || !file) return content;
  const { id, name, mediaType, size } = file;
  const conversation_id = artifact.sessionId.replace(
    /^ses_/,
    'conv_',
  ) as OrderItem['conversation_id'] & string;
  return { ...content, file_id: id, conversation_id, name, media_type: mediaType, size };
}

/** The questions of a series, in their order. */
function ofSeries(db: DatabasePort, folder: string, ref: string): Partial<OrderItem> {
  const rows = db
    .query(
      `SELECT json_extract(value,'$.content.question') AS question FROM decisions
      WHERE folder=? AND series_key || coalesce('#' || series_edition,'')=?
      ORDER BY position,created_at,rowid`,
    )
    .all(folder, ref) as { question: string }[];
  return rows.length ? { text: rows.map(({ question }) => question).join('\n') } : {};
}

/** What a recipient needs to fetch the content of a thing. */
export function orderThing(
  { db, record, file }: { db: DatabasePort; record: (id: string) => unknown; file: FolderFiles },
  folder: string,
  ref: string,
): Partial<OrderItem> {
  if (ref.startsWith('art_')) return ofArtifact(record(ref) as Artifact | undefined, ref);
  if (ref.startsWith('upl_')) {
    const found = file(ref);
    if (!found) return {};
    const { name, mediaType, size } = found;
    return { file_id: ref as AttachmentId, name, media_type: mediaType, size };
  }
  const sql = wording[ref.slice(0, 4) as keyof typeof wording];
  if (!sql) return ofSeries(db, folder, ref);
  const found = db.query(sql).get(folder, ref) as { text: string } | null;
  return found ? { text: found.text } : {};
}

/** The items of the canvas that show any of these references. */
export function itemsOf(db: DatabasePort, folder: string, refs: string[]): string[] {
  const rows = db
    .query(
      `SELECT id FROM canvas_items WHERE folder=? AND released_at IS NULL
        AND ref IN (SELECT value FROM json_each(?))`,
    )
    .all(folder, JSON.stringify(refs)) as { id: string }[];
  return rows.map(({ id }) => id);
}

import { conversationId } from '../backend-contracts';
import type { Conversation, DatabasePort, SessionId } from '../contracts';

export interface ConversationMetadata {
  session_id: SessionId;
  created_at: string;
  activity_at: string;
  title: string;
  folder_id: number | null;
  folder_name: string | null;
  pinned: number;
  archived: number;
  title_state: Conversation['titleSource'] | 'attempted' | null;
}
export type OrderedConversation = ConversationMetadata & { ordinal: number };

export const conversationRows = `SELECT c.*,f.id AS folder_id,f.name AS folder_name
  FROM conversations c JOIN sessions s ON s.id=c.session_id
  LEFT JOIN conversation_folders f ON f.id=c.conversation_folder_id AND f.working_folder=s.folder`;
// Preserve existing ordinal cursors. The high half of the safe integer range
// carries the pinned phase and its ordinal even if the anchor changes later.
const pinnedCursorStart = 2 ** 52;

interface Listing {
  folder: string;
  cursor: number;
  limit: number;
  folderId: number | undefined;
  archived: boolean;
}

export function listRows(
  db: DatabasePort,
  { folder, cursor, limit, folderId, archived }: Listing,
): { rows: OrderedConversation[]; nextCursor: number | undefined } {
  const pinnedPhase = !archived && cursor >= pinnedCursorStart;
  const before =
    pinnedPhase && cursor !== Number.MAX_SAFE_INTEGER ? cursor - pinnedCursorStart : cursor;
  const boundary = archived ? 'c.ordinal < ?2' : '(c.pinned,c.ordinal) < (?4,?2)';
  const order = archived ? 'c.ordinal DESC' : 'c.pinned DESC,c.ordinal DESC';
  const filter = folderId === undefined ? '' : `AND c.conversation_folder_id=?${archived ? 4 : 5}`;
  const rows = db
    .query(
      `${conversationRows}
       WHERE s.folder=?1 AND c.archived=${Number(archived)} AND ${boundary} ${filter}
       ORDER BY ${order} LIMIT ?3`,
    )
    .all(
      folder,
      before,
      limit + 1,
      ...(archived ? [] : [Number(pinnedPhase)]),
      ...(folderId === undefined ? [] : [folderId]),
    ) as OrderedConversation[];
  const anchor = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    rows: rows.slice(0, limit),
    nextCursor: anchor
      ? anchor.ordinal + (!archived && anchor.pinned ? pinnedCursorStart : 0)
      : undefined,
  };
}

export function localConversationTitle(row: ConversationMetadata, opening: () => string): string {
  return row.title_state === 'manual' || row.title_state === 'model' ? row.title : opening();
}

export function describeConversation(
  row: ConversationMetadata,
  opening: () => string,
): Conversation {
  const source =
    row.title_state === 'manual' || row.title_state === 'model' ? row.title_state : undefined;
  return {
    id: conversationId(row.session_id),
    sessionId: row.session_id,
    title: localConversationTitle(row, opening) || 'New conversation',
    ...(source ? { titleSource: source } : {}),
    ...(row.folder_id !== null && row.folder_name !== null
      ? { conversationFolder: { id: row.folder_id, name: row.folder_name } }
      : {}),
    ...(row.pinned ? { pinned: true } : {}),
    ...(row.archived ? { archived: true } : {}),
    createdAt: row.created_at,
    lastActivityAt: row.activity_at,
  };
}

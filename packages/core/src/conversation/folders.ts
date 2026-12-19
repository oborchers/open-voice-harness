import type {
  ConversationFolder,
  ConversationFolderPage,
  DatabasePort,
  SessionId,
} from '../contracts';

export class ConversationFolderMissing extends Error {}
export class ConversationFolderConflict extends Error {}

export class ConversationFolders {
  constructor(private readonly db: DatabasePort) {}

  list(scope: string, before: number, limit: number): ConversationFolderPage {
    const rows = this.db
      .query(
        'SELECT id,name FROM conversation_folders WHERE working_folder=? AND id<? ORDER BY id DESC LIMIT ?',
      )
      .all(scope, before, limit + 1) as ConversationFolder[];
    return {
      folders: rows.slice(0, limit),
      ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.id } : {}),
    };
  }

  get(scope: string, id: number): ConversationFolder {
    const row = this.db
      .query('SELECT id,name FROM conversation_folders WHERE working_folder=? AND id=?')
      .get(scope, id) as ConversationFolder | null;
    if (!row) throw new ConversationFolderMissing('Conversation folder not found');
    return row;
  }

  create(scope: string, name: string): ConversationFolder {
    const row = this.db
      .query(
        `INSERT INTO conversation_folders(working_folder,name) VALUES(?,?)
        ON CONFLICT(working_folder,name) DO NOTHING RETURNING id,name`,
      )
      .get(scope, name) as ConversationFolder | null;
    if (!row) throw new ConversationFolderConflict('A folder already has that name');
    return row;
  }

  move(scope: string, session: SessionId, folderId: number | null): void {
    if (folderId !== null) this.get(scope, folderId);
    this.db
      .query(
        `UPDATE conversations SET conversation_folder_id=?1 WHERE session_id=?2
        AND EXISTS (SELECT 1 FROM sessions WHERE id=?2 AND folder=?3)`,
      )
      .run(folderId, session, scope);
  }

  rename(scope: string, id: number, name: string): ConversationFolder {
    const row = this.db
      .query(
        `UPDATE OR IGNORE conversation_folders SET name=? WHERE working_folder=? AND id=?
        RETURNING id,name`,
      )
      .get(name, scope, id) as ConversationFolder | null;
    if (row) return row;
    this.get(scope, id);
    throw new ConversationFolderConflict('A folder already has that name');
  }

  remove(scope: string, id: number): ConversationFolder {
    const row = this.db
      .query(
        `DELETE FROM conversation_folders WHERE working_folder=? AND id=?
        AND NOT EXISTS (SELECT 1 FROM conversations WHERE conversation_folder_id=?)
        RETURNING id,name`,
      )
      .get(scope, id, id) as ConversationFolder | null;
    if (row) return row;
    this.get(scope, id);
    throw new ConversationFolderConflict('Move conversations out before deleting this folder');
  }
}

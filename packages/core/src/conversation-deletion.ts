import type { DatabasePort, SessionId } from './contracts';
import type { Kernel } from './kernel';
import type { Workspace } from './composition/workspace';
import { conversationId } from './backend-contracts';
import {
  removeConversationHistory,
  removeConversationMetadata,
  type Conversations,
} from './conversation';
import { removeVoiceState } from './call';
import { removeHostedResults } from './tool-call';

/** Cross-domain cleanup uses the caller's existing transaction and deletion order. */
export class ConversationDeletion {
  constructor(
    private readonly db: DatabasePort,
    private readonly kernel: Pick<
      Kernel,
      'removeSessionRecords' | 'removeSessionEvents' | 'removeSession'
    >,
    private readonly conversations: Pick<Conversations, 'discardRecording'>,
    private readonly workspace: Pick<Workspace, 'releaseArtifacts'>,
  ) {}
  /** Nothing to keep yet. A call that left nothing behind does not count. */
  unused(id: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          `SELECT 1 FROM conversations WHERE session_id=?1
      AND title_state IS NULL
      AND NOT EXISTS (SELECT 1 FROM conversation_text_models WHERE session_id=?1 UNION ALL SELECT 1 FROM conversation_text_efforts WHERE session_id=?1)
      AND conversation_folder_id IS NULL
      AND pinned=0 AND archived=0
      AND NOT EXISTS (SELECT 1 FROM transcript WHERE session_id=?1)
      AND NOT EXISTS (SELECT 1 FROM records WHERE session_id=?1)
      AND NOT EXISTS (SELECT 1 FROM typed_inputs WHERE session_id=?1)`,
        )
        .get(id),
    );
  }
  remove(id: SessionId): void {
    this.conversations.discardRecording(id);
    this.retireExternalRetries(id);
    this.workspace.releaseArtifacts(id);
    this.db
      .query(
        'DELETE FROM idempotency WHERE EXISTS (SELECT 1 FROM records WHERE session_id=? AND instr(idempotency.result,records.id)>0)',
      )
      .run(id);
    removeConversationHistory(this.db, id);
    removeVoiceState(this.db, id);
    this.kernel.removeSessionRecords(id);
    removeHostedResults(this.db, id);
    this.kernel.removeSessionEvents(id);
    removeConversationMetadata(this.db, id);
    this.db
      .query(
        `
      DELETE FROM idempotency
      WHERE scope=? OR scope=? OR scope GLOB ? OR scope GLOB ? OR scope GLOB ?
        OR instr(result,?)>0 OR instr(result,?)>0`,
      )
      .run(
        `agent:${id}`,
        `delivery:${id}`,
        `*:agent-event:${id}`,
        `*:typed:${id}`,
        `*:upload:${id}`,
        id,
        conversationId(id),
      );
    this.kernel.removeSession(id);
  }

  private retireExternalRetries(id: SessionId): void {
    // Keep only the scoped key. An empty result marks an accepted request whose content was erased.
    // Its items leave the canvas, and a repeated command must not bring them back or act on others.
    this.db
      .query(
        `UPDATE idempotency SET fingerprint='', result='' WHERE substr(scope,1,10)='["canvas",'
        AND EXISTS (SELECT 1 FROM records WHERE session_id=? AND instr(idempotency.result,records.id)>0)`,
      )
      .run(id);
    this.db
      .query(
        `
      UPDATE idempotency SET fingerprint='', result=''
      WHERE CASE WHEN json_valid(scope) THEN json_extract(scope,'$[1]') END = 'message'
        AND result IN (SELECT json_quote(id) FROM records WHERE session_id=? AND kind='msg')
      OR CASE WHEN json_valid(scope) THEN json_extract(scope,'$[1]') END = 'agent-job'
        AND json_extract(nullif(result,''),'$.taskId') IN (
          SELECT id FROM records WHERE session_id=? AND kind='task'
        )
    `,
      )
      .run(id, id);
    // A text or file sent without a conversation must not land in another one on a retry.
    this.db
      .query(
        `UPDATE idempotency SET fingerprint='', result=''
      WHERE scope GLOB 'artifact-create:*' AND result IN (SELECT json_quote(id) FROM records WHERE session_id=?)
      OR scope GLOB 'file-destination:*' AND result=json_quote(?)`,
      )
      .run(id, conversationId(id));
  }
}

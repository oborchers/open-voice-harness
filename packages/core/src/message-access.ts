import { conversationId } from './backend-contracts';
import type { DatabasePort, SessionId } from './contracts';
import { InputError } from './contracts';

export class MessageAccessDenied extends Error {
  constructor(
    message = 'Standalone messages require a grant for this conversation or an open task ID',
  ) {
    super(message);
  }
}

interface Sender {
  principal: string;
  name: string | null;
  previousAccess: boolean;
}

interface Grant {
  principal: string;
  session_id: SessionId;
  folder: string;
}
type Mode = 'transition' | 'restricted';

function messageMode(db: Pick<DatabasePort, 'query'>): Mode {
  return (
    db.query('SELECT mode FROM standalone_message_policy WHERE singleton=1').get() as {
      mode: Mode;
    }
  ).mode;
}

const activeTransition = `(configured_digest IS NULL OR EXISTS (
  SELECT 1 FROM configured_token
  WHERE principal='token:' || id AND configured_digest=digest AND enabled=1 AND revoked=0
))`;

export class MessageAccess {
  constructor(private readonly db: DatabasePort) {}

  target(principal: string): { sessionId: SessionId; folder: string } | undefined {
    const row = this.db
      .query(
        `SELECT s.id AS sessionId,s.folder FROM standalone_message_grants g
       JOIN sessions s ON s.id=g.session_id WHERE g.principal=?`,
      )
      .get(principal) as { sessionId: SessionId; folder: string } | null;
    return row ?? undefined;
  }

  inTransition(principal: string): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM transition_message_senders WHERE principal=? AND ${activeTransition}
       AND (SELECT mode FROM standalone_message_policy WHERE singleton=1)='transition'`,
      )
      .get(principal);
  }

  setMode(mode: Mode): void {
    this.db.query('UPDATE standalone_message_policy SET mode=? WHERE singleton=1').run(mode);
  }

  set(principal: string, sessionId: SessionId | null): void {
    this.db.transaction(() => {
      if (
        !this.db
          .query(
            `SELECT 1 FROM issued_tokens WHERE 'token:' || id=?1
         UNION ALL SELECT 1 FROM oauth_clients WHERE 'oauth:' || id=?1`,
          )
          .get(principal)
      )
        throw new InputError('Issued token or OAuth client not found');
      if (sessionId) {
        this.db
          .query(
            `INSERT INTO standalone_message_grants VALUES(?,?)
           ON CONFLICT(principal) DO UPDATE SET session_id=excluded.session_id`,
          )
          .run(principal, sessionId);
      } else {
        this.db.query('DELETE FROM standalone_message_grants WHERE principal=?').run(principal);
      }
      this.db.query('DELETE FROM transition_message_senders WHERE principal=?').run(principal);
    });
  }
}

/** Read the policy without creating, upgrading or writing the runtime database. */
export function messageAccessPreview(db: Pick<DatabasePort, 'query'>) {
  const installed = !!db
    .query("SELECT 1 FROM sqlite_schema WHERE name='transition_message_senders'")
    .get();
  const previous = installed
    ? `SELECT principal FROM transition_message_senders WHERE ${activeTransition}`
    : `SELECT principal FROM clients WHERE previousAccess`;
  const senders = db
    .query(
      `WITH clients(principal,name,previousAccess) AS (
      SELECT 'token:' || id,sender,1 FROM issued_tokens
      UNION ALL SELECT 'token:' || id,'configured',1 FROM configured_token WHERE enabled=1 AND revoked=0
      UNION ALL SELECT 'oauth:' || id,NULL,confirmed FROM oauth_clients
      UNION ALL SELECT 'local',NULL,EXISTS(SELECT 1 FROM sessions)
    )
    SELECT principal,name,principal IN (${previous}) AS previousAccess FROM clients ORDER BY principal`,
    )
    .all() as Array<Omit<Sender, 'previousAccess'> & { previousAccess: number }>;
  const rows = installed
    ? (db
        .query(
          `SELECT g.principal,g.session_id,s.folder FROM standalone_message_grants g
         JOIN sessions s ON s.id=g.session_id`,
        )
        .all() as Grant[])
    : [];
  const grants = new Map(
    rows.map(({ principal, session_id, folder }) => [
      principal,
      { conversationId: conversationId(session_id), folder },
    ]),
  );
  const clients = senders.map(({ principal, name, previousAccess }) => ({
    principal,
    name,
    previousAccess: previousAccess === 1,
    target: grants.get(principal) ?? null,
  }));
  return {
    mode: installed
      ? messageMode(db)
      : clients.some((client) => client.previousAccess)
        ? ('transition' as const)
        : ('restricted' as const),
    migrationPending: !installed,
    clients,
  };
}

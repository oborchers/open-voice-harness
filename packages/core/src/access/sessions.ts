import type { DatabasePort, Digest } from '../contracts';

export interface BrowserSession {
  context: string;
  claim: string;
  value: string;
  expires: number;
  deadline: number;
}
/** Only digests of opaque browser credentials reach durable storage. */
export class BrowserSessions {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  put(token: string, session: BrowserSession): void {
    this.db
      .query('INSERT OR REPLACE INTO browser_sessions VALUES(?,?,?,?,?,?)')
      .run(
        this.digest.hash(token),
        session.context,
        session.claim,
        session.value,
        session.expires,
        session.deadline,
      );
  }
  get(token: string): BrowserSession | undefined {
    const row = this.db
      .query('SELECT context,claim,value,expires,deadline FROM browser_sessions WHERE digest=?')
      .get(this.digest.hash(token)) as BrowserSession | null;
    return row ?? undefined;
  }
  remove(token: string): void {
    this.db.query('DELETE FROM browser_sessions WHERE digest=?').run(this.digest.hash(token));
  }
  removeIdentity({ context, claim, value }: BrowserSession): void {
    this.db
      .query('DELETE FROM browser_sessions WHERE context=? AND claim=? AND value=?')
      .run(context, claim, value);
  }
  prune(now: number): void {
    this.db.query('DELETE FROM browser_sessions WHERE expires<=?').run(now);
  }
}

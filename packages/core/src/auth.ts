import type { DatabasePort, Digest } from './contracts';

export class Tokens {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  register(token: string, sender: string, agentSubmit = false): void {
    if (token.length < 32 || !sender.trim())
      throw new Error('Token requires 32 characters and a sender');
    this.db
      .query('INSERT OR REPLACE INTO tokens(digest,sender,agent_submit) VALUES(?,?,?)')
      .run(this.digest.hash(token), sender, Number(agentSubmit));
  }
  access(token: string): { owner: string; submit: boolean } | undefined {
    const owner = this.digest.hash(token);
    const row = this.db.query('SELECT agent_submit FROM tokens WHERE digest=?').get(owner) as {
      agent_submit: number;
    } | null;
    return row ? { owner, submit: row.agent_submit === 1 } : undefined;
  }
  sender(token: string): string | undefined {
    const row = this.db
      .query('SELECT sender FROM tokens WHERE digest=?')
      .get(this.digest.hash(token)) as { sender: string } | null;
    return row?.sender;
  }
}

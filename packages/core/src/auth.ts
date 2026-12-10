import type { DatabasePort, Digest } from './contracts';

export class Tokens {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  register(token: string, sender: string): void {
    if (token.length < 32 || !sender.trim())
      throw new Error('Token requires 32 characters and a sender');
    this.db.query('INSERT OR REPLACE INTO tokens VALUES(?,?)').run(this.digest.hash(token), sender);
  }
  sender(token: string): string | undefined {
    const row = this.db
      .query('SELECT sender FROM tokens WHERE digest=?')
      .get(this.digest.hash(token)) as { sender: string } | null;
    return row?.sender;
  }
}

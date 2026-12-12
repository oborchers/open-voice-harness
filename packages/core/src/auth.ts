import type { DatabasePort, Digest } from './contracts';

export class Tokens {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  register(token: string, sender: string, agentSubmit = false): void {
    if (sender.startsWith('oauth:')) throw new Error('The oauth: sender prefix is reserved');
    if (token.length < 32 || !sender.trim())
      throw new Error('Token requires 32 characters and a sender');
    this.db
      .query('INSERT OR REPLACE INTO tokens(digest,sender,agent_submit) VALUES(?,?,?)')
      .run(this.digest.hash(token), sender, Number(agentSubmit));
  }
  credential(token: string): { owner: string; submit: boolean; sender: string } | undefined {
    const owner = this.digest.hash(token);
    const row = this.db
      .query('SELECT sender,agent_submit FROM tokens WHERE digest=?')
      .get(owner) as {
      sender: string;
      agent_submit: number;
    } | null;
    return row ? { owner, sender: row.sender, submit: row.agent_submit === 1 } : undefined;
  }
  access(token: string): { owner: string; submit: boolean } | undefined {
    const credential = this.credential(token);
    return credential && { owner: credential.owner, submit: credential.submit };
  }
  sender(token: string): string | undefined {
    return this.credential(token)?.sender;
  }
}

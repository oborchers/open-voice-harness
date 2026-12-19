import type { DatabasePort, Digest, Identity } from '../contracts';

interface TokenEntry {
  id: string;
  sender: string;
  agent_submit: number;
  transcript_verify: number;
}

interface TokenInfo {
  id: string;
  sender: string;
  submit: boolean;
  transcriptVerify?: true;
}

function tokenInfo(row: TokenEntry): TokenInfo {
  return {
    id: row.id,
    sender: row.sender,
    submit: row.agent_submit === 1,
    ...(row.transcript_verify === 1 ? { transcriptVerify: true } : {}),
  };
}

const configured = 'configured';

export class Tokens {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
    private readonly identity: Identity,
  ) {}

  register(token: string, sender: string, agentSubmit = false, transcriptVerify = false): string {
    if (sender === configured || sender === 'local' || /^(oauth|operator|token):/.test(sender))
      throw new Error('Token sender is reserved');
    if (token.length < 32 || !sender.trim())
      throw new Error('Token requires 32 characters and a sender');
    const id = this.identity.next('tok');
    this.db
      .query(
        'INSERT INTO issued_tokens(id,digest,sender,agent_submit,transcript_verify) VALUES(?,?,?,?,?)',
      )
      .run(id, this.digest.hash(token), sender, Number(agentSubmit), Number(transcriptVerify));
    return id;
  }

  configure(token: string | undefined): void {
    if (token === undefined) {
      this.db.query('UPDATE configured_token SET enabled=0 WHERE singleton=1').run();
      return;
    }
    if (token.length < 32) throw new Error('Configured token requires 32 characters');
    const digest = this.digest.hash(token);
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO configured_token VALUES(1,?,?,1,0) ON CONFLICT(singleton) DO UPDATE SET
          revoked=CASE WHEN digest=excluded.digest THEN revoked ELSE 0 END,
          digest=excluded.digest, enabled=1`,
        )
        .run(this.identity.next('tok'), digest);
      this.db.query('DELETE FROM issued_tokens WHERE digest=?').run(digest);
    });
  }

  issued(): TokenInfo[] {
    const rows = this.db
      .query(
        'SELECT id,sender,agent_submit,transcript_verify FROM issued_tokens ORDER BY sender,id',
      )
      .all() as TokenEntry[];
    return rows.map(tokenInfo);
  }

  configuredOwner(): string | undefined {
    const row = this.db
      .query('SELECT id FROM configured_token WHERE enabled=1 AND revoked=0')
      .get() as { id: string } | null;
    return row?.id;
  }

  list(): TokenInfo[] {
    const entries = this.issued();
    if (this.configuredOwner())
      entries.unshift({ id: configured, sender: configured, submit: false });
    return entries;
  }

  setTranscriptVerify(id: string, enabled: boolean): void {
    const updated = this.db
      .query('UPDATE issued_tokens SET transcript_verify=? WHERE id=? RETURNING id')
      .get(Number(enabled), id);
    if (!updated) throw new Error('Token ID not found');
  }

  revoke(id: string): void {
    if (id === configured) {
      this.db.query('UPDATE configured_token SET revoked=1 WHERE singleton=1').run();
      return;
    }
    this.db.transaction(() => {
      this.issuedDigest(id);
      this.db.query('DELETE FROM issued_tokens WHERE id=?').run(id);
    });
  }

  rotate(id: string, token: string): void {
    this.db.transaction(() => {
      const current = this.issuedDigest(id);
      const next = this.digest.hash(token);
      if (token.length < 32 || next === current) throw new Error('Invalid replacement token');
      this.db.query('UPDATE issued_tokens SET digest=? WHERE id=?').run(next, id);
    });
  }

  private issuedDigest(id: string): string {
    const row = this.db.query('SELECT digest FROM issued_tokens WHERE id=?').get(id) as {
      digest: string;
    } | null;
    if (!row) throw new Error('Token ID not found');
    return row.digest;
  }

  fingerprint(token: string): string {
    return this.digest.hash(token);
  }

  credential(token: string): (Omit<TokenInfo, 'id'> & { owner: string }) | undefined {
    const digest = this.digest.hash(token);
    const row = this.db
      .query('SELECT id,sender,agent_submit,transcript_verify FROM issued_tokens WHERE digest=?')
      .get(digest) as TokenEntry | null;
    if (row) {
      const { id, ...grants } = tokenInfo(row);
      return { owner: id, ...grants };
    }
    const active = this.db
      .query(
        'SELECT id FROM configured_token WHERE singleton=1 AND digest=? AND enabled=1 AND revoked=0',
      )
      .get(digest) as { id: string } | null;
    if (active) return { owner: active.id, sender: configured, submit: false };
  }

  ownsSender(owner: string, sender: string): boolean {
    const rows = this.db
      .query('SELECT id FROM issued_tokens WHERE sender=? LIMIT 2')
      .all(sender) as { id: string }[];
    return rows.length === 1 && rows[0]?.id === owner;
  }

  access(token: string): { owner: string; submit: boolean } | undefined {
    const credential = this.credential(token);
    return credential && { owner: credential.owner, submit: credential.submit };
  }

  sender(token: string): string | undefined {
    return this.credential(token)?.sender;
  }
}

export function ownsResource(owner: string | undefined, subject: unknown): boolean {
  return Boolean(owner) && owner === subject;
}

export function jobPrincipal(owner: string): string {
  return owner.startsWith('oauth:') ? owner : `token:${owner}`;
}

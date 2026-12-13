import type { DatabasePort, OidcConfig } from '@ovh/core/contracts';
import type {
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientError,
  InvalidGrantError,
  TemporarilyUnavailableError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { digest, newToken } from '../runtime';
import { oauthEncryption } from './encryption';

const oauthAccessSeconds = 300;
const codeSeconds = 120;
const pendingSeconds = 300;
const day = 86400;
const clientSeconds = 30 * day;
const familySeconds = 30 * day;
const refreshSeconds = 7 * day;
const maxPendingClients = 64;
const maxClients = 512;

const schema = `
  CREATE TABLE IF NOT EXISTS oauth_key (id INTEGER PRIMARY KEY CHECK(id=1), sealed TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS oauth_clients (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, confirmed INTEGER NOT NULL, sealed TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_families (
    id TEXT PRIMARY KEY, deadline INTEGER NOT NULL, expires INTEGER NOT NULL, sealed TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_codes (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, sealed TEXT NOT NULL,
    family TEXT REFERENCES oauth_families(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    id TEXT PRIMARY KEY, family TEXT NOT NULL REFERENCES oauth_families(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens(family);
`;

type Identity = OidcConfig['allowed_users'][number] & { context: string };
export interface Grant {
  clientId: string;
  resource: string;
  identity: Identity;
  refresh: boolean;
}
export interface Code extends Grant {
  redirectUri: string;
  challenge: string;
}
interface Family extends Grant {
  id: string;
  deadline: number;
}
interface Token {
  family: string;
  expires: number;
  kind: 'access' | 'refresh';
  used: 0 | 1;
}
const invalidGrant = () => new InvalidGrantError('Invalid or expired OAuth grant');

export class OAuthStore {
  private readonly encryption: ReturnType<typeof oauthEncryption>;
  constructor(
    private readonly db: DatabasePort,
    keyReference: string,
    private readonly now: () => number,
  ) {
    this.encryption = oauthEncryption(keyReference);
    db.exec(schema);
    db.transaction(() => {
      const row = db.query('SELECT sealed FROM oauth_key WHERE id=1').get() as {
        sealed: string;
      } | null;
      if (!row) {
        db.query('INSERT INTO oauth_key VALUES(1,?)').run(this.encryption.seal('key', true));
        return;
      }
      try {
        this.encryption.open('key', row.sealed);
      } catch {
        throw new Error('Remote OAuth encryption key does not match the database');
      }
    });
  }

  client(id: string): OAuthClientInformationFull | undefined {
    const row = this.db
      .query('SELECT sealed FROM oauth_clients WHERE id=? AND expires>?')
      .get(id, this.now()) as { sealed: string } | null;
    return row
      ? this.encryption.open<OAuthClientInformationFull>(`clients:${id}`, row.sealed)
      : undefined;
  }
  register(client: OAuthClientInformationFull): OAuthClientInformationFull {
    return this.db.transaction(() => {
      this.prune();
      this.checkCapacity(0, maxPendingClients);
      const id = client.client_id;
      this.db
        .query('INSERT INTO oauth_clients VALUES(?,?,0,?)')
        .run(id, this.now() + pendingSeconds, this.encryption.seal(`clients:${id}`, client));
      return client;
    });
  }
  issueCode(data: Code): string {
    return this.db.transaction(() => {
      this.prune();
      this.confirm(data.clientId);
      const code = newToken();
      const id = digest.hash(code);
      this.db
        .query('INSERT INTO oauth_codes(id,expires,sealed) VALUES(?,?,?)')
        .run(id, this.now() + codeSeconds, this.encryption.seal(`codes:${id}`, data));
      return code;
    });
  }
  code(clientId: string, value: string): Code & { family: string | null } {
    const id = digest.hash(value);
    const row = this.db
      .query('SELECT sealed,family FROM oauth_codes WHERE id=? AND expires>?')
      .get(id, this.now()) as { sealed: string; family: string | null } | null;
    if (!row) throw invalidGrant();
    const code = this.encryption.open<Code>(`codes:${id}`, row.sealed);
    if (code.clientId !== clientId) throw invalidGrant();
    return { ...code, family: row.family };
  }
  exchangeCode(
    clientId: string,
    value: string,
    redirectUri: string | undefined,
    resource: string,
    allowed: (grant: Grant) => boolean,
  ) {
    return this.db.transaction(() => {
      const code = this.code(clientId, value);
      if (code.redirectUri !== redirectUri || code.resource !== resource || !allowed(code))
        throw invalidGrant();
      if (code.family) {
        this.deleteFamily(code.family);
        return { revoked: code.family };
      }
      const { identity } = code;
      const id = newToken();
      const deadline = this.now() + (code.refresh ? familySeconds : oauthAccessSeconds);
      const grant: Grant = { clientId, resource, identity, refresh: code.refresh };
      this.db
        .query('INSERT INTO oauth_families VALUES(?,?,?,?)')
        .run(
          id,
          deadline,
          this.now() + refreshSeconds,
          this.encryption.seal(`families:${id}`, grant),
        );
      this.db
        .query('UPDATE oauth_codes SET family=?,expires=? WHERE id=?')
        .run(id, deadline, digest.hash(value));
      return { tokens: this.issueTokens({ ...grant, id, deadline }) };
    });
  }
  rotate(clientId: string, value: string, resource: string, allowed: (grant: Grant) => boolean) {
    return this.db.transaction(() => {
      const id = digest.hash(value);
      const token = this.token(id);
      const family = token && this.family(token.family);
      if (
        token?.kind !== 'refresh' ||
        family?.clientId !== clientId ||
        family.resource !== resource
      )
        throw invalidGrant();
      if (token.used) {
        this.deleteFamily(family.id);
        return { revoked: family.id };
      }
      if (token.expires <= this.now() || !allowed(family)) throw invalidGrant();
      this.db
        .query("UPDATE oauth_tokens SET used=1 WHERE id=? OR (family=? AND kind='access')")
        .run(id, family.id);
      this.db
        .query('UPDATE oauth_families SET expires=? WHERE id=?')
        .run(Math.min(family.deadline, this.now() + refreshSeconds), family.id);
      return { tokens: this.issueTokens(family), replaced: family.id };
    });
  }
  access(value: string): (Family & { expires: number }) | undefined {
    const token = this.token(digest.hash(value));
    if (token?.kind !== 'access' || token.used || token.expires <= this.now()) return;
    const family = this.family(token.family);
    if (family && this.client(family.clientId)) return { ...family, expires: token.expires };
  }
  revoke(clientId: string, value: string): string | undefined {
    return this.db.transaction(() => {
      const token = this.token(digest.hash(value));
      const family = token && this.family(token.family);
      if (family?.clientId !== clientId) return;
      this.deleteFamily(family.id);
      return family.id;
    });
  }
  private checkCapacity(confirmed: 0 | 1, limit: number): void {
    const { count } = this.db
      .query('SELECT count(*) AS count FROM oauth_clients WHERE confirmed=?')
      .get(confirmed) as { count: number };
    if (count >= limit) throw new TemporarilyUnavailableError('OAuth client registration is full');
  }
  private confirm(id: string): void {
    const row = this.db.query('SELECT confirmed FROM oauth_clients WHERE id=?').get(id) as {
      confirmed: number;
    } | null;
    if (!row) throw new InvalidClientError('Unknown or expired client');
    if (!row.confirmed) this.checkCapacity(1, maxClients);
    this.db
      .query('UPDATE oauth_clients SET confirmed=1,expires=? WHERE id=?')
      .run(this.now() + clientSeconds, id);
  }
  private token(id: string): Token | undefined {
    return this.db.query('SELECT family,expires,kind,used FROM oauth_tokens WHERE id=?').get(id) as
      Token | undefined;
  }
  private family(id: string): Family | undefined {
    const row = this.db
      .query('SELECT deadline,sealed FROM oauth_families WHERE id=? AND expires>?')
      .get(id, this.now()) as { deadline: number; sealed: string } | null;
    return row
      ? { ...this.encryption.open<Grant>(`families:${id}`, row.sealed), id, deadline: row.deadline }
      : undefined;
  }
  private issueTokens(family: Family): OAuthTokens {
    const now = this.now();
    const expiry = Math.min(family.deadline, now + oauthAccessSeconds);
    const refresh = Math.min(family.deadline, now + refreshSeconds);
    const access_token = this.insertToken(family.id, 'access', expiry);
    const refreshToken = family.refresh
      ? { refresh_token: this.insertToken(family.id, 'refresh', refresh) }
      : {};
    this.prune();
    this.confirm(family.clientId);
    return {
      access_token,
      ...refreshToken,
      token_type: 'Bearer',
      expires_in: expiry - now,
      scope: 'ovh',
    };
  }
  private insertToken(family: string, kind: Token['kind'], expires: number): string {
    const value = newToken();
    this.db
      .query('INSERT INTO oauth_tokens(id,family,kind,expires) VALUES(?,?,?,?)')
      .run(digest.hash(value), family, kind, expires);
    return value;
  }
  private deleteFamily(id: string): void {
    this.db.query('DELETE FROM oauth_families WHERE id=?').run(id);
  }
  private prune(): void {
    const now = this.now();
    this.db.query('DELETE FROM oauth_clients WHERE expires<=?').run(now);
    this.db.query('DELETE FROM oauth_codes WHERE expires<=?').run(now);
    this.db.query('DELETE FROM oauth_families WHERE expires<=?').run(now);
    this.db.query("DELETE FROM oauth_tokens WHERE kind='access' AND expires<=?").run(now);
  }
}

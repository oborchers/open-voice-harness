import { isConversationPath } from './conversation-api';
import type { OidcConfig } from '@ovh/core/contracts';
import type { BrowserSessions, BrowserSession } from '@ovh/core';

interface Transaction {
  state: string;
  nonce: string;
  verifier: string;
}
interface Protocol {
  random(): string;
  now(): number;
  after(ms: number, work: () => void): () => void;
  begin(redirectUri: string): Promise<{ transaction: Transaction; url: string }>;
  complete(url: URL, transaction: Transaction): Promise<Record<string, unknown>>;
}
const sessionCookie = '__Host-ovh-session';
const transactionCookie = '__Host-ovh-login';
function cookie(request: Request, name: string): string {
  return (
    request.headers
      .get('cookie')
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1) ?? ''
  );
}
function cookieHeader(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
}
function redirect(location: string, setCookie: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      'Set-Cookie': setCookie,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
function denied(request: Request, status = 401): Response {
  if (new URL(request.url).pathname.startsWith('/v1/'))
    return Response.json(
      { error: status === 401 ? 'Sign-in required' : 'Forbidden' },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  return new Response(
    '<!doctype html><html lang="en"><title>Sign in</title><h1>Sign-in required</h1><a href="/auth/login">Sign in</a></html>',
    {
      status,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );
}
export class BrowserAuth {
  private readonly pending = new Map<string, { transaction?: Transaction; expires: number }>();
  private readonly active = new Map<string, Map<() => void, () => void>>();
  private readonly idle: number;
  private readonly maximum: number;
  constructor(
    private readonly settings: OidcConfig,
    private readonly origin: string,
    private readonly protocol: Protocol,
    private readonly sessions: BrowserSessions,
  ) {
    this.idle = (settings.session_seconds ?? 604800) * 1000;
    this.maximum = (settings.max_session_seconds ?? 2592000) * 1000;
  }
  private session(request: Request): BrowserSession | undefined {
    const id = cookie(request, sessionCookie);
    const session = this.sessions.get(id);
    const allowed =
      session?.context === JSON.stringify([this.settings.issuer, this.settings.client_id]) &&
      this.settings.allowed_users.some(
        (user) => user.claim === session.claim && user.value === session.value,
      );
    if (
      session &&
      allowed &&
      session.expires > this.protocol.now() &&
      session.deadline > this.protocol.now()
    ) {
      session.expires = Math.min(this.protocol.now() + this.idle, session.deadline);
      this.sessions.put(id, session);
      return session;
    }
    this.invalidate(id);
    return undefined;
  }
  authorize(request: Request): Response | undefined {
    const path = new URL(request.url).pathname;
    if (!this.isPublicRequest(request) || !this.allowsOrigin(request, path))
      return denied(request, 403);
    return this.session(request) ? undefined : denied(request);
  }
  private allowsOrigin(request: Request, path: string): boolean {
    const origin = request.headers.get('origin');
    const sameOrigin = origin === this.origin;
    const site = request.headers.get('sec-fetch-site');
    const operation = `${request.method} ${path}`;
    if (operation === 'POST /v1/requests/answer' || operation === 'PUT /v1/settings/approvals')
      return sameOrigin && (site === null || site === 'same-origin');

    const reader =
      request.method === 'GET' &&
      (['/v1/session', '/v1/events'].includes(path) || isConversationPath(path));
    if (reader) return sameOrigin || (origin === null && site === 'same-origin');
    return sameOrigin || (path !== '/v1/audio' && ['GET', 'HEAD'].includes(request.method));
  }
  actor(request: Request): string | undefined {
    const session = this.session(request);
    return session ? `${session.claim}:${session.value}` : undefined;
  }
  private isPublicRequest(request: Request): boolean {
    // The configured TLS terminator preserves Host. Forwarding headers confer no authority.
    return request.headers.get('host')?.toLowerCase() === new URL(this.origin).host;
  }
  async route(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/auth/')) return;
    if (!this.isPublicRequest(request)) return denied(request, 403);
    try {
      return await this.authRoute(request, url);
    } catch {
      return new Response('Sign-in failed', {
        status: 403,
        headers: {
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Set-Cookie': cookieHeader(transactionCookie, '', 0),
        },
      });
    }
  }
  private async authRoute(request: Request, url: URL): Promise<Response> {
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /auth/login':
        return this.login();
      case 'GET /auth/callback':
        return this.callback(request, url);
      case 'GET /auth/session':
        return this.account(request);
      case 'POST /auth/logout':
        return this.logout(request);
      default:
        return new Response('Route not found', { status: 404 });
    }
  }
  private async login(): Promise<Response> {
    this.prune();
    if (this.pending.size >= 128) return new Response('Too many sign-in attempts', { status: 429 });
    const id = this.protocol.random();
    // Reserve capacity before asynchronous discovery.
    this.pending.set(id, {
      expires: this.protocol.now() + 300000,
    });
    try {
      const { transaction, url } = await this.protocol.begin(`${this.origin}/auth/callback`);
      this.pending.set(id, { transaction, expires: this.protocol.now() + 300000 });
      return redirect(url, cookieHeader(transactionCookie, id, 300));
    } catch (error) {
      this.pending.delete(id);
      throw error;
    }
  }
  private async callback(request: Request, url: URL): Promise<Response> {
    const id = cookie(request, transactionCookie);
    const pending = this.pending.get(id);
    this.pending.delete(id);
    if (!pending?.transaction || pending.expires <= this.protocol.now())
      throw new Error('Invalid login transaction');
    const callback = new URL(`${this.origin}/auth/callback`);
    callback.search = url.search;
    const claims = await this.protocol.complete(callback, pending.transaction);
    const user = this.settings.allowed_users.find(({ claim, value }) => {
      if (claim !== 'email') return claims[claim] === value;
      return (
        claims['email_verified'] === true &&
        typeof claims['email'] === 'string' &&
        claims['email'].toLowerCase() === value.toLowerCase()
      );
    });
    if (!user) throw new Error('User not allowed');
    this.invalidate(cookie(request, sessionCookie));
    const token = this.protocol.random();
    const deadline = this.protocol.now() + this.maximum;
    const expires = Math.min(this.protocol.now() + this.idle, deadline);
    this.sessions.put(token, {
      ...user,
      context: JSON.stringify([this.settings.issuer, this.settings.client_id]),
      deadline,
      expires,
    });
    const response = redirect(
      '/',
      cookieHeader(sessionCookie, token, Math.floor(this.maximum / 1000)),
    );
    response.headers.append('Set-Cookie', cookieHeader(transactionCookie, '', 0));
    return response;
  }
  private logout(request: Request): Response {
    if (request.headers.get('origin') !== this.origin) return denied(request, 403);
    this.invalidate(cookie(request, sessionCookie));
    return new Response(
      '<!doctype html><html lang="en"><title>Signed out</title><h1>Signed out</h1><a href="/auth/login">Sign in</a></html>',
      {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Set-Cookie': cookieHeader(sessionCookie, '', 0),
          'Content-Security-Policy':
            "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        },
      },
    );
  }
  private account(request: Request): Response {
    const session = this.session(request);
    if (!session) return denied(request);
    return new Response(
      `<!doctype html><html lang="en"><title>Sign-in</title><h1>Signed in</h1><p>Sign-in remains active while you use the page or audio. Sign in again by ${new Date(session.deadline).toISOString()}.</p><form method="post" action="/auth/logout"><button>Sign out</button></form><a href="/">Conversation</a></html>`,
      {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        },
      },
    );
  }
  watch(request: Request, expired: () => void): () => void {
    const id = cookie(request, sessionCookie);
    const watchers = this.active.get(id) ?? new Map<() => void, () => void>();
    this.active.set(id, watchers);
    watchers.set(expired, () => {});
    const refresh = () => {
      const session = this.session(request);
      if (!session) return;
      const delay = Math.min(this.idle / 2, session.deadline - this.protocol.now(), 2147483647);
      watchers.set(expired, this.protocol.after(delay, refresh));
    };
    refresh();
    return () => {
      watchers.get(expired)?.();
      watchers.delete(expired);
      if (!watchers.size) this.active.delete(id);
    };
  }
  private invalidate(id: string): void {
    this.sessions.remove(id);
    const watchers = this.active.get(id);
    this.active.delete(id);
    for (const [expired, cancel] of watchers ?? []) {
      cancel();
      expired();
    }
  }
  private prune(): void {
    const now = this.protocol.now();
    for (const [id, entry] of this.pending) if (entry.expires <= now) this.pending.delete(id);
    this.sessions.prune(now);
  }
  close(): void {
    for (const watchers of this.active.values()) for (const cancel of watchers.values()) cancel();
    this.active.clear();
  }
}

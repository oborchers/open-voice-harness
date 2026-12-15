import { isSettingsPath } from './access';
import { pages, signInLabel } from './auth-pages';
import { htmlPage } from './html-page';
import { isConversationPath } from './conversation-api';
import { isInboxPath } from './inbox-api';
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
type LoginContinuation = (request: Request, sessionId: string) => string;

const sessionCookie = '__Host-ovh-session';
const transactionCookie = '__Host-ovh-login';
const transactionSeconds = 300;
const maxPendingTransactions = 128;
export function cookie(request: Request, name: string): string {
  return (
    request.headers
      .get('cookie')
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1) ?? ''
  );
}
export function cookieHeader(name: string, value: string, seconds: number): string {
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
class Refusal extends Error {
  constructor(readonly page: 'attemptExpired' | 'noAccess') {
    super(page);
  }
}
export class BrowserAuth {
  private readonly pending = new Map<
    string,
    { transaction?: Transaction; expires: number; resume?: LoginContinuation }
  >();
  private readonly active = new Map<string, Map<() => void, () => void>>();
  private readonly idle: number;
  private readonly maximum: number;
  private readonly context: string;
  private readonly label: string;
  constructor(
    private readonly settings: OidcConfig,
    private readonly origin: string,
    private readonly protocol: Protocol,
    private readonly sessions: BrowserSessions,
  ) {
    this.idle = (settings.session_seconds ?? 604800) * 1000;
    this.maximum = (settings.max_session_seconds ?? 2592000) * 1000;
    this.context = JSON.stringify([settings.issuer, settings.client_id]);
    this.label = signInLabel(settings.issuer);
  }
  private currentSession(id: string): BrowserSession | undefined {
    if (!id) return;
    const session = this.sessions.get(id);
    if (
      session?.context === this.context &&
      session.expires > this.protocol.now() &&
      session.deadline > this.protocol.now() &&
      this.settings.allowed_users.some(
        (user) => user.claim === session.claim && user.value === session.value,
      )
    )
      return session;
  }
  private denied(request: Request, status = 401): Response {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/v1/'))
      return Response.json(
        { error: status === 401 ? 'Sign-in required' : 'Forbidden' },
        { status, headers: { 'Cache-Control': 'no-store' } },
      );
    if (status === 403) return htmlPage(pages.notAllowed(`${this.origin}/`), status);
    const page = cookie(request, sessionCookie) ? pages.sessionExpired : pages.signIn;
    return htmlPage(page(this.label, isSettingsPath(path) ? path : undefined), status);
  }
  private session(request: Request): BrowserSession | undefined {
    const id = cookie(request, sessionCookie);
    const session = this.currentSession(id);
    if (session) {
      session.expires = Math.min(this.protocol.now() + this.idle, session.deadline);
      this.sessions.put(id, session);
      return session;
    }
    this.invalidate(id);
    return undefined;
  }
  authorize(request: Request): Response | undefined {
    const result = this.authenticate(request);
    if (result instanceof Response) return result;
  }
  authenticate(request: Request): BrowserSession | Response {
    const path = new URL(request.url).pathname;
    if (!this.isPublicRequest(request) || !this.allowsOrigin(request, path))
      return this.denied(request, 403);
    return this.session(request) ?? this.denied(request);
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
      (['/v1/session', '/v1/events'].includes(path) ||
        isConversationPath(path) ||
        isInboxPath(path));
    if (reader) return sameOrigin || (origin === null && site === 'same-origin');
    return sameOrigin || (path !== '/v1/audio' && ['GET', 'HEAD'].includes(request.method));
  }
  actor(request: Request): string | undefined {
    const session = this.session(request);
    return session ? `${session.claim}:${session.value}` : undefined;
  }
  authenticatedSession(request: Request) {
    const id = cookie(request, sessionCookie);
    const session = this.isPublicRequest(request) ? this.currentSession(id) : undefined;
    return session ? { id, ...session } : undefined;
  }
  startLogin(resume: LoginContinuation): Promise<Response> {
    return this.login(resume);
  }
  private isPublicRequest(request: Request): boolean {
    // The configured TLS terminator preserves Host. Forwarding headers confer no authority.
    return request.headers.get('host')?.toLowerCase() === new URL(this.origin).host;
  }
  async route(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/auth/')) return;
    if (!this.isPublicRequest(request)) return this.denied(request, 403);
    try {
      return await this.authRoute(request, url);
    } catch (error) {
      const page = error instanceof Refusal ? pages[error.page] : pages.failed;
      return htmlPage(page(this.label), 403, {
        'Referrer-Policy': 'no-referrer',
        'Set-Cookie': cookieHeader(transactionCookie, '', 0),
      });
    }
  }
  private async authRoute(request: Request, url: URL): Promise<Response> {
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /auth/login': {
        const path = url.searchParams.get('returnTo');
        return this.login(path && isSettingsPath(path) ? () => path : undefined);
      }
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
  private async login(resume?: LoginContinuation): Promise<Response> {
    this.prune();
    if (this.pending.size >= maxPendingTransactions) {
      const oldest = this.pending.keys().next().value!;
      this.pending.delete(oldest);
    }
    const id = this.protocol.random();
    // Reserve capacity before asynchronous discovery.
    const pending: { transaction?: Transaction; expires: number; resume?: LoginContinuation } = {
      expires: this.protocol.now() + transactionSeconds * 1000,
      ...(resume ? { resume } : {}),
    };
    this.pending.set(id, pending);
    try {
      const { transaction, url } = await this.protocol.begin(`${this.origin}/auth/callback`);
      if (this.pending.get(id) !== pending) throw new Error('Login transaction evicted');
      pending.transaction = transaction;
      pending.expires = this.protocol.now() + transactionSeconds * 1000;
      return redirect(url, cookieHeader(transactionCookie, id, transactionSeconds));
    } catch (error) {
      this.pending.delete(id);
      throw error;
    }
  }
  private async callback(request: Request, url: URL): Promise<Response> {
    const id = cookie(request, transactionCookie);
    const pending = this.pending.get(id);
    if (!pending?.transaction || pending.expires <= this.protocol.now())
      throw new Refusal('attemptExpired');
    const { transaction } = pending;
    const state = url.searchParams.getAll('state');
    if (state.length !== 1 || state[0] !== transaction.state) {
      this.pending.delete(id);
      throw new Error('Invalid login state');
    }
    // Keep the reservation until completion so logout can cancel it. The state is single-use.
    delete pending.transaction;
    try {
      const callback = new URL(`${this.origin}/auth/callback`);
      callback.search = url.search;
      const claims = await this.protocol.complete(callback, transaction);
      if (this.pending.get(id) !== pending) throw new Error('Login transaction cancelled');
      return this.signIn(request, claims, pending.resume);
    } finally {
      this.pending.delete(id);
    }
  }
  private signIn(
    request: Request,
    claims: Record<string, unknown>,
    resume?: LoginContinuation,
  ): Response {
    const issuer = claims['iss'];
    if (
      typeof issuer !== 'string' ||
      !URL.canParse(issuer) ||
      new URL(issuer).href !== new URL(this.settings.issuer).href
    )
      throw new Refusal('noAccess');
    const users = this.settings.allowed_users;
    const user =
      users.find(({ claim, value }) => claim === 'sub' && claims['sub'] === value) ??
      users.find(({ claim, value }) => {
        if (claim !== 'email') return claims[claim] === value;
        return (
          claims['email_verified'] === true &&
          typeof claims['email'] === 'string' &&
          claims['email'].toLowerCase() === value.toLowerCase()
        );
      });
    if (!user) throw new Refusal('noAccess');
    const token = this.protocol.random();
    const location = resume?.(request, token) ?? '/';
    this.invalidate(cookie(request, sessionCookie));
    const deadline = this.protocol.now() + this.maximum;
    const expires = Math.min(this.protocol.now() + this.idle, deadline);
    this.sessions.put(token, {
      ...user,
      context: this.context,
      deadline,
      expires,
    });
    const response = redirect(
      location,
      cookieHeader(sessionCookie, token, Math.floor(this.maximum / 1000)),
    );
    response.headers.append('Set-Cookie', cookieHeader(transactionCookie, '', 0));
    return response;
  }
  private logout(request: Request): Response {
    if (request.headers.get('origin') !== this.origin) return this.denied(request, 403);
    this.pending.delete(cookie(request, transactionCookie));
    const id = cookie(request, sessionCookie);
    const session = this.currentSession(id);
    if (session) {
      this.sessions.removeIdentity(session);
      for (const token of this.active.keys()) if (!this.sessions.get(token)) this.revoke(token);
    } else {
      this.invalidate(id);
    }
    const response = htmlPage(pages.signedOut(this.label), 200, {
      'Referrer-Policy': 'no-referrer',
      'Set-Cookie': cookieHeader(sessionCookie, '', 0),
    });
    response.headers.append('Set-Cookie', cookieHeader(transactionCookie, '', 0));
    return response;
  }
  private account(request: Request): Response {
    const session = this.session(request);
    if (!session) return this.denied(request);
    return htmlPage(pages.account(session.deadline));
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
    if (id) this.sessions.remove(id);
    this.revoke(id);
  }
  private revoke(id: string): void {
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
    this.pending.clear();
    for (const watchers of this.active.values()) for (const cancel of watchers.values()) cancel();
    this.active.clear();
  }
}

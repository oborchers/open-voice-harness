import { cookie, cookieHeader, type BrowserAuth } from './browser-auth';

interface Authorization {
  clientId: string;
  clientName?: string;
  redirectUri: string;
  state?: string;
  challenge: string;
  resource: string;
  refresh: boolean;
  submit: boolean;
}
interface Flow {
  input: Authorization;
  form: string;
  expires: number;
  sessionId?: string;
}
const transactionCookie = '__Host-ovh-oauth';
const seconds = 300;
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
};
function consentHeaders(target: string) {
  const origin = new URL(target).origin;
  return {
    ...headers,
    'Content-Security-Policy': `default-src 'none'; form-action 'self' ${origin}; frame-ancestors 'none'`,
  };
}
function invalid(status = 403): Response {
  return new Response('OAuth authorization is unavailable or expired. Restart from the client.', {
    status,
    headers,
  });
}
function escaped(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function consentPage(flow: Flow): Response {
  const name = escaped(flow.input.clientName ?? flow.input.clientId);
  const target = escaped(flow.input.redirectUri);
  const actions = flow.input.submit ? ' This client can also submit agent jobs.' : '';
  return new Response(
    `<!doctype html><html lang="en"><title>Authorize client</title><h1>Authorize client</h1>
<p>Client name (provided by the client): <strong>${name}</strong></p>
<p>Callback: ${target}</p><p>Allow this client to use your Open Voice Harness for its own messages and tasks?${actions}</p>
<form method="post" action="/oauth/consent">
<input type="hidden" name="confirm" value="${flow.form}">
<button name="decision" value="allow">Allow</button>
<button name="decision" value="deny">Deny</button>
</form></html>`,
    {
      headers: {
        ...consentHeaders(flow.input.redirectUri),
        // Preserve the browser's Origin header on the same-origin confirmation POST.
        'Referrer-Policy': 'same-origin',
        'Content-Type': 'text/html; charset=utf-8',
      },
    },
  );
}

export function oauthConsent(
  browser: BrowserAuth,
  ports: { origin: string; random(): string; now(): number },
  complete: (result: {
    input: Authorization;
    identity: { claim: string; value: string; context: string };
    allowed: boolean;
  }) => URL,
) {
  const pending = new Map<string, Flow>();
  function current(request: Request) {
    const id = cookie(request, transactionCookie);
    const flow = pending.get(id);
    return flow && flow.expires > ports.now() ? { id, flow } : undefined;
  }
  async function route(request: Request): Promise<Response> {
    const transaction = current(request);
    if (!transaction) return invalid();
    const { id, flow } = transaction;
    const path = new URL(request.url).pathname;
    if (path === '/oauth/login' && request.method === 'GET') {
      if (flow.sessionId) return invalid();
      return browser.startLogin((callback, sessionId) => {
        if (current(callback)?.flow !== flow || flow.sessionId)
          throw new Error('Invalid OAuth login continuation');
        flow.sessionId = sessionId;
        return '/oauth/consent';
      });
    }
    const session = browser.authenticatedSession(request);
    if (path !== '/oauth/consent' || !session || session.id !== flow.sessionId) return invalid();
    if (request.method === 'GET') return consentPage(flow);
    if (request.method !== 'POST' || request.headers.get('origin') !== ports.origin)
      return invalid();
    const decision = await consentDecision(request, flow.form);
    if (!decision || current(request)?.flow !== flow || !browser.authenticatedSession(request))
      return invalid();
    pending.delete(id);
    const { claim, value, context } = session;
    const location = complete({
      input: flow.input,
      identity: { claim, value, context },
      allowed: decision === 'allow',
    });
    return new Response(null, {
      status: 303,
      headers: {
        ...consentHeaders(flow.input.redirectUri),
        Location: location.href,
        'Set-Cookie': cookieHeader(transactionCookie, '', 0),
      },
    });
  }
  return {
    begin(input: Authorization) {
      const now = ports.now();
      for (const [id, flow] of pending) if (flow.expires <= now) pending.delete(id);
      if (pending.size >= 128) return;
      const id = ports.random();
      pending.set(id, { input, form: ports.random(), expires: now + seconds * 1000 });
      return { location: '/oauth/login', cookie: cookieHeader(transactionCookie, id, seconds) };
    },
    route,
    close: () => pending.clear(),
  };
}

async function consentDecision(request: Request, confirmation: string) {
  if (
    request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded' ||
    !request.body
  )
    return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let body = '';
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 1024) {
        void reader.cancel().catch(() => {});
        return;
      }
      body += decoder.decode(part.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  const form = new URLSearchParams(body + decoder.decode());
  if (form.size !== 2 || form.get('confirm') !== confirmation) return;
  const value = form.get('decision');
  return value === 'allow' || value === 'deny' ? value : undefined;
}

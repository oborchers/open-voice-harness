import { generateKeyPairSync, sign, createHash, createHmac } from 'node:crypto';

export const invalidTokens = ['signature', 'iss', 'aud', 'exp', 'nonce', 'none', 'HS256'] as const;
export type TokenFault = typeof invalidTokens[number] | 'unverified' | 'denied';
export function fakeIdp() {
  const keys = [0, 1].map(() => generateKeyPairSync('rsa', { modulusLength: 2048 }));
  let key = 0;
  let fault: TokenFault | undefined;
  let verifierFault = false;
  let jwksReads = 0;
  let tokenRequests = 0;
  let clientSecret: string | undefined;
  let email = 'Person@Example.test';
  let sub = 'allowed';
  const codes = new Map<string, URLSearchParams>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/.well-known/openid-configuration') return Response.json({
        issuer: server.url.origin,
        authorization_endpoint: `${server.url.origin}/authorize`,
        token_endpoint: `${server.url.origin}/token`,
        jwks_uri: `${server.url.origin}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        ...(clientSecret ? { token_endpoint_auth_methods_supported: ['client_secret_post'] } : {}),
      });
      if (url.pathname === '/jwks') {
        jwksReads++;
        return Response.json({ keys: [{ ...keys[key]!.publicKey.export({ format: 'jwk' }), kid: `key-${key}`, alg: 'RS256', use: 'sig' }] });
      }
      if (url.pathname === '/authorize') {
        const code = crypto.randomUUID();
        codes.set(code, url.searchParams);
        const callback = new URL(url.searchParams.get('redirect_uri')!);
        callback.searchParams.set('code', code);
        callback.searchParams.set('state', url.searchParams.get('state')!);
        return Response.redirect(callback);
      }
      if (url.pathname === '/token') {
        tokenRequests++;
        const body = new URLSearchParams(await request.text());
        if (clientSecret && (body.get('client_id') !== 'test-client' || body.get('client_secret') !== clientSecret))
          return Response.json({ error: 'invalid_client' }, { status: 401 });
        const params = codes.get(body.get('code')!);
        codes.delete(body.get('code')!);
        const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
        if (!params || verifierFault || challenge !== params.get('code_challenge') || body.get('redirect_uri') !== params.get('redirect_uri'))
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const claims = {
          iss: fault === 'iss' ? 'https://wrong.example' : server.url.origin,
          aud: fault === 'aud' ? 'wrong' : 'test-client',
          sub: fault === 'denied' ? 'unknown' : sub,
          email, email_verified: fault !== 'unverified',
          exp: Math.floor(Date.now() / 1000) + (fault === 'exp' ? -3600 : 3600),
          iat: Math.floor(Date.now() / 1000),
          nonce: fault === 'nonce' ? 'wrong' : params.get('nonce'),
        };
        const header = { alg: fault === 'none' ? 'none' : fault === 'HS256' ? 'HS256' : 'RS256', kid: `key-${key}` };
        const input = [header, claims].map((v) => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
        const signature = fault === 'none' ? '' : fault === 'HS256'
          ? createHmac('sha256', 'fixture-secret').update(input).digest('base64url')
          : sign('RSA-SHA256', Buffer.from(input), keys[fault === 'signature' ? 1 - key : key]!.privateKey).toString('base64url');
        return Response.json({ access_token: 'fixture-access', token_type: 'Bearer', expires_in: 3600, id_token: `${input}.${signature}` });
      }
      return new Response('Not found', { status: 404 });
    },
  });
  return {
    issuer: server.url.origin,
    stop: () => server.stop(true),
    fault: (value?: TokenFault) => { fault = value; },
    rejectVerifier: () => { verifierFault = true; },
    rotate: () => { key = 1 - key; },
    reads: () => jwksReads,
    exchanges: () => tokenRequests,
    requireClientSecret: (value: string) => { clientSecret = value; },
    identity: (subject: string, address: string) => { sub = subject; email = address; },
  };
}

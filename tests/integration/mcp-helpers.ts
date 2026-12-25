import { mkdirSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { JsonValue } from '@ovh/core/contracts';

export const cleanup: (() => void)[] = [];
export function put(path: string, value: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
export function workspace(profile = '') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-mcp-')));
  cleanup.push(() => rmSync(root, { force: true, recursive: true }));
  const home = join(root, 'global');
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  put(join(home, 'config.toml'), `config_version=1\n${profile}`);
  return { root, home, cwd, port: 0 };
}
export function launch(opts: ReturnType<typeof workspace>) {
  const runtime = start(opts);
  cleanup.push(() => runtime.close());
  return runtime;
}
/** The catalog that a conversation loads on its own when it is prepared. */
export async function loaded(app: ReturnType<typeof launch>, ...servers: string[]) {
  const missing = () => servers.some((server) => !app.mcp.catalog(server));
  for (let tries = 0; missing() && tries < 500; tries++) await Bun.sleep(5);
  if (missing()) throw new Error(`No catalog of ${servers.join(', ')}`);
}
export function outcome(envelope: { text: string }) {
  return JSON.parse(envelope.text) as { status: string; result: JsonValue };
}
export const stdioFixture = resolve('tests/fixtures/mcp/stdio.mjs');
export function stdio(name: string, marker: string, mode = '', env = '') {
  return `[servers.${JSON.stringify(name)}]\ntransport="stdio"\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify([stdioFixture, name, marker, mode])}\n${env}`;
}
const echoSchema = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
};
export function httpPeer(
  options: {
    tools?: { name: string; description?: string; inputSchema: JsonValue; _meta?: JsonValue }[];
    listTools?: (cursor?: string) => {
      tools: { name: string; inputSchema: JsonValue }[];
      nextCursor?: string;
    } | null;
    capabilities?: JsonValue;
    instructions?: string;
    result?: JsonValue | ((name: string | undefined, args: JsonValue | undefined) => JsonValue);
    callGate?: Promise<void>;
    listGate?: Promise<void>;
    onCall?: (args: JsonValue | undefined) => void;
    onMethod?: (method: string, params: JsonValue | undefined) => void;
    agentAttachments?: boolean;
    oauth?: boolean;
    browserCallback?: string;
    onRefresh?: () => Promise<void>;
    /** Answers a refresh instead of the provider. */
    refreshResponse?: () => Response | undefined;
    onUnauthorized?: () => void;
    onToken?: () => Promise<void>;
    fallbackResourceMetadata?: boolean;
    rejectDiscoveryScopes?: boolean;
    hang?: boolean;
    mode?: 'paged' | 'repeated' | 'oversized' | 'call-error' | 'agent';
  } = {},
) {
  const counts = {
    initialize: 0,
    list: 0,
    call: 0,
    refresh: 0,
    token: 0,
    authorize: 0,
    google: 0,
    refreshReplay: 0,
    register: 0,
    requests: 0,
  };
  let challenge = '';
  let registeredRedirect = '';
  let registeredClient = '';
  let expired = false;
  let token = 'fixture-access-initial';
  let refresh = 'fixture-refresh';
  const scopes = 'openid email';
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const base = listener.url.origin;
      const url = new URL(request.url);
      if (
        options.fallbackResourceMetadata &&
        url.pathname === '/.well-known/oauth-protected-resource/mcp'
      )
        return new Response('No metadata at this path', { status: 404 });
      if (url.pathname === '/.well-known/oauth-protected-resource')
        return Response.json({
          resource: `${base}/mcp`,
          authorization_servers: [base],
          scopes_supported: scopes.split(' '),
        });
      if (url.pathname === '/.well-known/oauth-authorization-server')
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          scopes_supported: scopes.split(' '),
          code_challenge_methods_supported: ['S256'],
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      if (url.pathname === '/register') {
        counts.register++;
        const metadata = (await request.json()) as {
          redirect_uris: string[];
          scope: string;
        };
        registeredRedirect = metadata.redirect_uris[0]!;
        if (options.rejectDiscoveryScopes && metadata.scope)
          return Response.json({ error: 'invalid_scope' }, { status: 400 });
        if (
          (registeredRedirect !== options.browserCallback &&
            !registeredRedirect.startsWith('http://127.0.0.1:')) ||
          (!options.rejectDiscoveryScopes && metadata.scope !== scopes)
        )
          return Response.json({ error: 'invalid_client_metadata' }, { status: 400 });
        registeredClient = `fixture-client-${counts.register}`;
        return Response.json({ ...metadata, client_id: registeredClient }, { status: 201 });
      }
      if (url.pathname === '/authorize') {
        counts.authorize++;
        const params = url.searchParams;
        if (
          params.get('client_id') !== registeredClient ||
          params.get('redirect_uri') !== registeredRedirect ||
          params.get('code_challenge_method') !== 'S256' ||
          (!options.rejectDiscoveryScopes && params.get('scope') !== scopes)
        )
          return new Response(null, { status: 400 });
        challenge = params.get('code_challenge')!;
        const google = new URL('/google-sign-in', base);
        google.searchParams.set('state', params.get('state')!);
        return Response.redirect(google);
      }
      if (url.pathname === '/google-sign-in') {
        counts.google++;
        const redirect = new URL(registeredRedirect);
        redirect.searchParams.set('state', url.searchParams.get('state')!);
        redirect.searchParams.set('code', 'fixture-authorization-code');
        return Response.redirect(redirect);
      }
      if (url.pathname === '/token') {
        const body = new URLSearchParams(await request.text());
        if (body.get('grant_type') === 'refresh_token') {
          counts.refresh++;
          await options.onRefresh?.();
          const answer = options.refreshResponse?.();
          if (answer) return answer;
          if (body.get('refresh_token') !== refresh) {
            counts.refreshReplay++;
            return Response.json({ error: 'invalid_grant' }, { status: 400 });
          }
          token = `fixture-access-refreshed-${counts.refresh}`;
          refresh = `fixture-refresh-${counts.refresh}`;
          expired = false;
        } else {
          counts.token++;
          await options.onToken?.();
          const bytes = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(body.get('code_verifier')!),
          );
          if (
            body.get('code') !== 'fixture-authorization-code' ||
            body.get('client_id') !== registeredClient ||
            body.get('redirect_uri') !== registeredRedirect ||
            Buffer.from(bytes).toString('base64url') !== challenge
          )
            return Response.json({ error: 'invalid_grant' }, { status: 400 });
          if (counts.token > 1) {
            token = `fixture-access-login-${counts.token}`;
            refresh = `fixture-refresh-login-${counts.token}`;
          }
        }
        return Response.json({
          access_token: token,
          refresh_token: refresh,
          token_type: 'Bearer',
          expires_in: 3600,
        });
      }
      if (url.pathname !== '/mcp') return new Response(null, { status: 404 });
      counts.requests++;
      if (
        options.oauth &&
        (expired || request.headers.get('authorization') !== `Bearer ${token}`)
      ) {
        options.onUnauthorized?.();
        return new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': options.fallbackResourceMetadata
              ? 'Bearer'
              : `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
          },
        });
      }
      if (request.method === 'GET') return new Response(null, { status: 405 });
      if (request.method !== 'POST') return new Response(null, { status: 204 });
      const value = (await request.json()) as {
        id?: number;
        method: string;
        params?: {
          protocolVersion?: string;
          arguments?: JsonValue;
          cursor?: string;
          name?: string;
        };
      };
      if (options.hang) return new Promise<Response>(() => {});
      options.onMethod?.(value.method, value.params);
      if (value.id === undefined) return new Response(null, { status: 202 });
      if (value.method === 'server/discover') return classicDiscovery(value.id);
      let result: unknown;
      if (value.method === 'initialize') {
        counts.initialize++;
        result = {
          protocolVersion: value.params!.protocolVersion,
          capabilities: options.capabilities ?? { tools: {} },
          serverInfo: { name: 'http-fixture', version: '1' },
          ...(options.instructions ? { instructions: options.instructions } : {}),
        };
      } else if (value.method === 'tools/list') {
        counts.list++;
        await options.listGate;
        if (options.listTools) {
          const result = options.listTools(value.params?.cursor);
          return Response.json({
            jsonrpc: '2.0',
            id: value.id,
            ...(result ? { result } : { error: { code: -32603, message: 'Fixture page failed' } }),
          });
        }
        if (options.tools)
          return Response.json({ jsonrpc: '2.0', id: value.id, result: { tools: options.tools } });
        if (options.mode === 'agent') {
          const tools = ['submit', 'status', 'result'].map((name) => {
            const properties: Record<string, JsonValue> = Object.fromEntries(
              (name === 'submit'
                ? ['session', 'taskId', 'prompt', 'idempotencyKey']
                : ['session', 'taskId']
              ).map((key) => [key, { type: 'string' }]),
            );
            const required = Object.keys(properties);
            if (name === 'submit' && options.agentAttachments)
              properties['attachments'] = { type: 'array', items: { type: 'object' } };
            return {
              name,
              inputSchema: {
                type: 'object',
                properties,
                required,
                additionalProperties: false,
              },
            };
          });
          return Response.json({ jsonrpc: '2.0', id: value.id, result: { tools } });
        }

        if (options.mode === 'oversized')
          return Response.json({
            jsonrpc: '2.0',
            id: value.id,
            result: {
              tools: Array.from({ length: 1001 }, (_, i) => ({
                name: `t${i}`,
                inputSchema: echoSchema,
              })),
            },
          });
        result = {
          tools: [
            {
              name: 'echo',
              description: `External description ${options.oauth ? token : ''}`,
              inputSchema: echoSchema,
            },
            {
              name: 'unsupported',
              inputSchema: {
                type: 'object',
                properties: { either: { oneOf: [{ type: 'string' }, { type: 'number' }] } },
              },
            },
          ],
        };
      } else {
        counts.call++;
        options.onCall?.(value.params?.arguments);
        await options.callGate;
        if (options.result !== undefined) {
          const result =
            typeof options.result === 'function'
              ? options.result(value.params?.name, value.params?.arguments)
              : options.result;
          return Response.json({ jsonrpc: '2.0', id: value.id, result });
        }
        if (options.mode === 'agent') {
          const response =
            value.params?.name === 'submit'
              ? { state: 'accepted' }
              : { state: 'completed', output: 'MCP agent completed' };
          const result =
            value.params?.name === 'status'
              ? { structuredContent: response, content: [] }
              : { content: [{ type: 'text', text: JSON.stringify(response) }] };
          return Response.json({ jsonrpc: '2.0', id: value.id, result });
        }

        if (
          options.mode === 'call-error' &&
          (value.params?.arguments as { text?: string })?.text === 'fail'
        )
          return Response.json({
            jsonrpc: '2.0',
            id: value.id,
            error: { code: -32602, message: 'Fixture arguments rejected' },
          });
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                label: 'http',
                input: value.params?.arguments,
                credential: options.oauth ? token : null,
              }),
            },
          ],
        };
      }
      if (
        value.method === 'tools/list' &&
        (options.mode === 'repeated' || (options.mode === 'paged' && !value.params?.cursor))
      )
        (result as { nextCursor?: string }).nextCursor = 'next-page';
      return Response.json({ jsonrpc: '2.0', id: value.id, result });
    },
  });
  cleanup.push(() => {
    void listener.stop(true);
  });
  return {
    url: `${listener.url.origin}/mcp`,
    counts,
    stop: () => listener.stop(true),
    expire: () => {
      expired = true;
    },
  };
}

export function classicDiscovery(id: number) {
  return Response.json({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: 'Method not found' },
  });
}

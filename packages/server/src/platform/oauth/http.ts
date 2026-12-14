import { createServer } from 'node:http';
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import {
  createOAuthMetadata,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
  type AuthRouterOptions,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { OAuthStore } from './store';
import type { oauthRedirects } from './redirects';
import { runtimeErrorClass } from '@ovh/core/contracts';
import { logRuntimeFailure } from '../process-diagnostics';

const metadataPath = '/.well-known/oauth-authorization-server';
const sdkPaths = new Set([
  '/authorize',
  '/register',
  '/token',
  '/revoke',
  metadataPath,
  '/.well-known/oauth-protected-resource/mcp',
]);

function precheck(
  store: OAuthStore,
  redirects: ReturnType<typeof oauthRedirects>,
  issuer: string,
): RequestHandler {
  return (request, response, next) => {
    const source: unknown = request.method === 'POST' ? request.body : request.query;
    const params = (source ?? {}) as Record<string, unknown>;
    if (request.path === '/authorize' && ['GET', 'POST'].includes(request.method)) {
      const client = typeof params['client_id'] === 'string' && store.client(params['client_id']);
      const uri = params['redirect_uri'];
      if (
        !client ||
        typeof uri !== 'string' ||
        !redirects.authorization(uri, client.redirect_uris)
      ) {
        response
          .status(400)
          .json({ error: 'invalid_request', error_description: 'Unknown client or callback' });
        return;
      }
      const location = response.location.bind(response);
      response.location = (value) => {
        if (!URL.canParse(value)) return location(value);
        const callback = new URL(value);
        callback.searchParams.set('iss', issuer);
        if (typeof params['state'] === 'string')
          callback.searchParams.set('state', params['state']);
        return location(callback.href);
      };
    }
    if (request.path === '/token' && params['grant_type'] === 'authorization_code') {
      const verifier = params['code_verifier'];
      if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
        response
          .status(400)
          .json({ error: 'invalid_request', error_description: 'Invalid PKCE code verifier' });
        return;
      }
    }
    next();
  };
}

function application(options: AuthRouterOptions, guard: RequestHandler) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  const metadata = createOAuthMetadata(options);
  app.get(metadataPath, (_request, response) => {
    response.json({ ...metadata, authorization_response_iss_parameter_supported: true });
  });
  app.use(express.urlencoded({ extended: false }), guard, mcpAuthRouter(options));
  const invalidBody: ErrorRequestHandler = (_error, _request, response, _next) => {
    response.status(400).json({ error: 'invalid_request' });
  };
  app.use(invalidBody);
  return app;
}

const socketRoot = '/tmp';
const socketDirectoryName = /^ovh-oauth-([1-9]\d{0,9})-[A-Za-z0-9]{6}$/;

function removeSocketDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    logRuntimeFailure({
      category: 'internal',
      location: 'oauth.cleanup',
      errorClass: runtimeErrorClass(error),
    });
  }
}

function exited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function removeOrphans(): void {
  for (const name of readdirSync(socketRoot)) {
    const pid = Number(socketDirectoryName.exec(name)?.[1]);
    if (!Number.isInteger(pid) || pid > 2147483647 || !exited(pid)) continue;
    const directory = join(socketRoot, name);
    try {
      const status = lstatSync(directory);
      if (
        status.isDirectory() &&
        status.uid === process.getuid?.() &&
        (status.mode & 0o777) === 0o700
      )
        removeSocketDirectory(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      logRuntimeFailure({
        category: 'internal',
        location: 'oauth.cleanup',
        errorClass: runtimeErrorClass(error),
      });
    }
  }
}

export function oauthHttp(
  options: AuthRouterOptions,
  store: OAuthStore,
  redirects: ReturnType<typeof oauthRedirects>,
) {
  const app = application(options, precheck(store, redirects, options.issuerUrl.href));
  // macOS has a 104-byte socket path limit. mkdtemp gives each runtime a private 0700 directory.
  removeOrphans();
  const directory = mkdtempSync(join(socketRoot, `ovh-oauth-${process.pid}-`));
  const socket = join(directory, 'http');
  const server = createServer(app);
  const ready = new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(socket, () => resolve(true));
  });
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(options.resourceServerUrl!);
  return {
    challenge(invalid: boolean): string {
      const error = invalid ? ', error="invalid_token"' : '';
      return `Bearer resource_metadata="${String(metadataUrl)}", scope="ovh"${error}`;
    },
    async route(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (!sdkPaths.has(url.pathname)) return new Response('Route not found', { status: 404 });
      if (!(await ready)) return new Response('OAuth transport unavailable', { status: 503 });
      const headers = new Headers();
      for (const name of ['accept', 'content-type', 'origin']) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      try {
        return await fetch(`http://localhost${url.pathname}${url.search}`, {
          unix: socket,
          method: request.method,
          headers,
          ...(request.body ? { body: request.body } : {}),
          signal: request.signal,
          redirect: 'manual',
        });
      } catch {
        return new Response('OAuth transport unavailable', { status: 503 });
      }
    },
    close() {
      server.close(() => removeSocketDirectory(directory));
      server.closeAllConnections();
    },
  };
}

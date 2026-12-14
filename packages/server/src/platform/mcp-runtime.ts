import { rmSync, readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { JsonValue, McpRuntime } from '@ovh/core/contracts';
import { McpGrantLockTimeout, mcpGrantProbeWaitMs, withMcpGrantLock } from './mcp-grant-lock';
import { digest, newToken } from './runtime';
import { scheduler } from './provider';
import { mcpFetch } from './mcp-http';
import { commandEnvironment } from './tool-process';

export function codexConfigPath(): string {
  return join(homedir(), '.codex/config.toml');
}
function grantPath(state: string, server: string): string {
  const name = /^[a-zA-Z0-9_-]+$/.test(server) ? server : digest.hash(server);
  return join(state, 'oauth', `${name}.json`);
}
export function removeMcpGrant(state: string, server: string): Promise<void> {
  return withMcpGrantLock(
    state,
    digest.hash(server),
    undefined,
    () => {
      rmSync(grantPath(state, server), { force: true });
      return Promise.resolve();
    },
    mcpGrantProbeWaitMs,
  );
}
export function mcpRuntime(
  cwd: string,
  state: string,
  stderr?: NonNullable<McpRuntime['stderr']>,
  grantLockWaitMs?: number,
): McpRuntime {
  const path = (server: string) => grantPath(state, server);
  return {
    cwd,
    ...(stderr ? { stderr } : {}),
    digest,
    scheduler,
    now: () => Date.now(),
    nonce: newToken,
    environment(names) {
      const env: { [name: string]: string } = {};
      for (const [key, value] of Object.entries(commandEnvironment()))
        if (value !== undefined) env[key] = value;
      for (const key of names) if (process.env[key] !== undefined) env[key] = process.env[key];
      return env;
    },
    readGrant(server) {
      const file = path(server);
      try {
        chmodSync(file, 0o600);
        return JSON.parse(readFileSync(file, 'utf8')) as JsonValue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw new Error('OAuth store is unreadable', { cause: error });
      }
    },
    writeGrant(server, value) {
      mkdirSync(join(state, 'oauth'), { recursive: true, mode: 0o700 });
      const temp = `${path(server)}.${newToken()}.tmp`;
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
      renameSync(temp, path(server));
    },
    withGrantLock(server, signal, work, waitMs) {
      return withMcpGrantLock(
        state,
        digest.hash(server),
        signal,
        work,
        grantLockWaitMs ?? waitMs,
      ).catch((error: unknown) => {
        if (error instanceof McpGrantLockTimeout) stderr?.(server, error.message);
        throw error;
      });
    },
    callback(redirect, receive, server) {
      const url = new URL(redirect);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
        throw new Error('OAuth requires a loopback redirect');
      const listener = Bun.serve({
        hostname: '127.0.0.1',
        port: Number(url.port),
        async fetch(request) {
          const incoming = new URL(request.url);
          if (incoming.pathname !== url.pathname) return new Response(null, { status: 404 });
          const ok = await receive(
            incoming.searchParams.get('code') ?? '',
            incoming.searchParams.get('state') ?? '',
          );
          return ok
            ? new Response(`Signed in to ${server}. You can close this tab.`)
            : new Response('Sign-in did not complete.', { status: 400 });
        },
      });
      url.port = String(listener.port);
      return {
        url: url.href,
        close: () => {
          void listener.stop(false);
        },
      };
    },
    fetch: mcpFetch,
  };
}

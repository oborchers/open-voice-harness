import { readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { JsonValue, McpRuntime } from '@ovh/core/contracts';
import { digest, newToken } from './runtime';
import { scheduler } from './provider';
import { mcpFetch } from './mcp-http';
import { commandEnvironment } from './tool-process';

export function codexConfigPath(): string {
  return join(homedir(), '.codex/config.toml');
}
export function mcpRuntime(
  cwd: string,
  state: string,
  stderr?: NonNullable<McpRuntime['stderr']>,
): McpRuntime {
  const root = join(state, 'oauth');
  const path = (server: string) =>
    join(root, `${/^[a-zA-Z0-9_-]+$/.test(server) ? server : digest.hash(server)}.json`);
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
      if (!existsSync(file)) return;
      chmodSync(file, 0o600);
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as JsonValue;
      } catch {
        throw new Error('OAuth store is unreadable');
      }
    },
    writeGrant(server, value) {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const temp = `${path(server)}.${newToken()}.tmp`;
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
      renameSync(temp, path(server));
    },
    callback(redirect, receive) {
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
          return new Response(null, { status: ok ? 204 : 400 });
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

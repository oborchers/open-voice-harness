import { parseCanvasCommand, type Store } from '@ovh/core';
import { InvalidInput, type CanvasResult } from '@ovh/core/contracts';
import { revoked } from './api-errors';
import { principal, senderName, type RequestIdentity } from './credentials';
import { readJson } from './request-json';

/** The canvas of the working folder that a server works in, as REST and MCP reach it. */
export interface CanvasDesk {
  canvas: Store['workspace']['canvas'];
  folder: string;
}

export function canvasDesk(store: Store, folder: string): CanvasDesk {
  return { canvas: store.workspace.canvas, folder };
}

/** Who gives a command, and the name it goes by unless the command names one. */
export interface CanvasSource {
  principal: string;
  user: boolean;
  name?: string;
}

/**
 * The one way by which REST and MCP run a command. Every action passes unchanged to the core, so
 * a new one needs no code here. A retry key of the transport is the request_id.
 */
export function runCanvas(
  { canvas, folder }: CanvasDesk,
  { name, ...caller }: CanvasSource,
  input: unknown,
  key: string,
): CanvasResult {
  const given = parseCanvasCommand(input);
  if (key && given.request_id !== undefined && given.request_id !== key)
    throw new InvalidInput(
      'Idempotency keys differ: field idempotency_key and the Idempotency-Key header',
    );
  const command = parseCanvasCommand({
    ...(name && { sender: name }),
    ...given,
    ...(key && { request_id: key }),
  });
  return canvas.run(folder, caller, command);
}

/** The user at a screen is one author, whatever the browser session. Everyone else is a sender. */
function source(identity: RequestIdentity, request: Request): CanvasSource {
  const browser =
    identity.kind === 'local' &&
    (request.headers.has('origin') || request.headers.has('sec-fetch-site'));
  if (identity.kind === 'operator' || browser) return { principal: 'user', user: true };
  return { principal: principal(identity), user: false, name: senderName(identity) };
}

const json = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'no-store' } });

/** The query of a read is the command list with its fields. */
function listCommand({ searchParams }: URL): Record<string, unknown> {
  const command: Record<string, unknown> = { action: 'list' };
  for (const name of ['since', 'after', 'class', 'sender']) {
    const value = searchParams.get(name);
    if (value === null) continue;
    command[name] = name === 'since' && value.trim() ? Number(value) : value;
  }
  return command;
}

/** `GET /v1/canvas` reads the canvas, `POST /v1/canvas/commands` runs one command on it. */
export function canvasApi(desk: CanvasDesk) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /v1/canvas')
      return json(runCanvas(desk, source(identity, request), listCommand(url), ''));
    if (route !== 'POST /v1/canvas/commands') return;
    const body = await readJson(request);
    if (!valid()) return revoked();
    const key = request.headers.get('idempotency-key') ?? '';
    return json(runCanvas(desk, source(identity, request), body, key));
  };
}

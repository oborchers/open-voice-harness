import { parseCanvasCommand, parseCanvasFile, type Store } from '@ovh/core';
import { InvalidInput, type CanvasResult } from '@ovh/core/contracts';
import { revoked, ServiceUnavailable } from './api-errors';
import { principal, senderName, type RequestIdentity } from './credentials';
import type { ClientFiles } from './file-client';
import { readBytes, readJson } from './request-json';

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

/**
 * A file that the user drops or pastes becomes an item of the canvas, where it is opened. The body
 * is the file itself, and the query names it.
 */
async function dropped(
  desk: CanvasDesk,
  files: ClientFiles | undefined,
  {
    request,
    source: caller,
    valid,
  }: { request: Request; source: CanvasSource; valid: () => boolean },
): Promise<Response> {
  if (!caller.user) return Response.json({ error: 'Only the user drops files' }, { status: 403 });
  if (!files) throw new ServiceUnavailable('Files unavailable');
  const query = Object.fromEntries(new URL(request.url).searchParams);
  const { name, topic, area } = parseCanvasFile(query);
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim();
  const bytes = await readBytes(request, files.maxDropBytes);
  if (!bytes)
    return Response.json(
      { error: `File is larger than ${files.maxDropBytes} bytes` },
      { status: 413 },
    );
  if (!valid()) return revoked();
  const file = files.drop(
    { name, mediaType: mediaType || 'application/octet-stream', topic, area },
    bytes,
  );
  desk.canvas.receive(desk.folder, { principal: caller.principal }, file);
  return json(runCanvas(desk, caller, { action: 'open', ref: file }, ''));
}

/**
 * `GET /v1/canvas` reads the canvas, `POST /v1/canvas/commands` runs one command on it and
 * `POST /v1/canvas/files` drops a file on it.
 */
export function canvasApi(desk: CanvasDesk, files?: ClientFiles) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === 'POST /v1/canvas/files')
      return dropped(desk, files, { request, source: source(identity, request), valid });
    if (route === 'GET /v1/canvas')
      return json(runCanvas(desk, source(identity, request), listCommand(url), ''));
    if (route !== 'POST /v1/canvas/commands') return;
    const body = await readJson(request);
    if (!valid()) return revoked();
    const key = request.headers.get('idempotency-key') ?? '';
    return json(runCanvas(desk, source(identity, request), body, key));
  };
}

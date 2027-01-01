import {
  DecisionMissing,
  DecisionRefused,
  parseDecisionAnswer,
  parseDecisionPut,
  parseDecisionRead,
  parseDecisionReport,
  type Decisions,
  type Reader,
  type Store,
} from '@ovh/core';
import {
  InputError,
  parseId,
  type DecisionEntries,
  type DecisionRead,
  type DecisionState,
  type Scheduler,
} from '@ovh/core/contracts';
import { revoked } from './api-errors';
import { principal, senderName, type RequestIdentity } from './credentials';
import { readJson } from './request-json';

/** The decisions of the working folder that a server works in, as REST and MCP reach them. */
export interface DecisionDesk {
  decisions: Decisions;
  folder: string;
  /** Calls back after each change of a decision in the folder. */
  watch(changed: () => void): () => void;
  /** Times a waiting read. Without one a read returns at once. */
  scheduler?: Scheduler | undefined;
}

export function decisionDesk(store: Store, folder: string, scheduler?: Scheduler): DecisionDesk {
  return {
    decisions: store.workspace.decisions,
    folder,
    scheduler,
    watch: (changed) =>
      store.workspace.subscribe((event) => {
        if (event.folder === folder && event.type === 'decision.changed') changed();
      }),
  };
}

interface Waiting {
  reader: Reader;
  signal: AbortSignal;
  valid: () => boolean;
}

/** Reads the log and, when it holds nothing new, waits for the first entry up to wait_seconds. */
export async function readEntries(
  desk: DecisionDesk,
  query: DecisionRead,
  { reader, signal, valid }: Waiting,
): Promise<DecisionEntries> {
  const read = () => desk.decisions.entries(desk.folder, query, reader);
  let result = read();
  const { scheduler } = desk;
  if (result.entries.length || !query.wait_seconds || !scheduler) return result;
  let over = false;
  let wake = () => {};
  const end = () => {
    over = true;
    wake();
  };
  const stop = scheduler.after(query.wait_seconds * 1000, end);
  const unwatch = desk.watch(() => wake());
  signal.addEventListener('abort', end, { once: true });
  try {
    while (!result.entries.length && !over && !signal.aborted) {
      await new Promise<void>((resume) => {
        wake = resume;
      });
      // A reader that left must not count the answers as sent on.
      if (!signal.aborted && valid()) result = read();
    }
    return result;
  } finally {
    stop();
    unwatch();
    signal.removeEventListener('abort', end);
  }
}

const states = new Set<string>([
  'open',
  'clarifying',
  'submitted',
  'answered',
  'done',
  'failed',
  'closed',
] satisfies DecisionState[]);

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

interface Call {
  desk: DecisionDesk;
  request: Request;
  url: URL;
  identity: RequestIdentity;
  valid: () => boolean;
  /** Whether the request is the user's own. */
  isUser: () => boolean;
}

/**
 * The signed-in user, or without sign-in a page of OVH itself: a browser names no origin when it
 * reads from its own server, but says that the request is of the same origin.
 */
function ownPage({ identity, request, isUser }: Call): boolean {
  if (identity.kind === 'operator') return true;
  return (
    identity.kind === 'local' &&
    (request.headers.get('sec-fetch-site') === 'same-origin' || isUser())
  );
}

/** The user reads without sending an answer on; every other reader is a sender. */
function reader(call: Call): Reader {
  return ownPage(call) ? {} : { principal: principal(call.identity) };
}

const author = ({ identity }: Call) => ({
  principal: principal(identity),
  name: senderName(identity),
});

function list(call: Call): Response {
  if (!ownPage(call)) return json({ error: 'Only the user lists all decisions' }, 403);
  const { desk, url } = call;
  const wanted = url.searchParams.getAll('state');
  if (!wanted.every((state) => states.has(state))) throw new InputError('Invalid state');
  const cursor = url.searchParams.get('cursor') ?? undefined;
  return json(desk.decisions.list(desk.folder, wanted as DecisionState[], cursor));
}

async function entries(call: Call): Promise<Response> {
  const { url, request, desk } = call;
  const number = (name: string) => {
    const value = url.searchParams.get(name);
    return value === null ? {} : { [name]: value.trim() ? Number(value) : value };
  };
  const replyTo = url.searchParams.get('reply_to');
  const query = parseDecisionRead({
    ...number('after'),
    ...number('wait_seconds'),
    ...(replyTo === null ? {} : { reply_to: replyTo }),
  });
  const waiting = { reader: reader(call), signal: request.signal, valid: call.valid };
  return json(await readEntries(desk, query, waiting));
}

async function body(call: Call): Promise<unknown> {
  const value = await readJson(call.request);
  if (!call.valid()) throw new Revoked();
  return value;
}
class Revoked extends Error {}

async function put(call: Call): Promise<Response> {
  const input = parseDecisionPut(await body(call));
  return json(call.desk.decisions.put(call.desk.folder, input, author(call)));
}

async function answer(call: Call, id: string): Promise<Response> {
  if (!call.isUser()) return json({ error: 'Only the user answers' }, 403);
  const input = parseDecisionAnswer(await body(call));
  return json(call.desk.decisions.answer(call.desk.folder, id, input));
}

async function report(call: Call, id: string): Promise<Response> {
  const input = parseDecisionReport(await body(call));
  if (input.id && input.id !== id) throw new InputError('The decision IDs differ');
  return json(call.desk.decisions.report(call.desk.folder, id, input, author(call)));
}

function dispatch(call: Call): Response | Promise<Response> | undefined {
  const { method } = call.request;
  const path = call.url.pathname;
  if (path === '/v1/decisions') {
    if (method === 'GET') return list(call);
    return method === 'POST' ? put(call) : undefined;
  }
  if (method === 'GET' && path === '/v1/decisions/entries') return entries(call);
  const match = /^\/v1\/decisions\/([^/]+)(\/answer|\/report)?$/.exec(path);
  if (!match) return;
  const [, named, action] = match;
  const id = parseId('dec', named!);
  if (method === 'GET' && !action)
    return json(call.desk.decisions.get(call.desk.folder, id, reader(call)));
  if (method !== 'POST' || !action) return;
  return action === '/answer' ? answer(call, id) : report(call, id);
}

/** Senders put, read and report decisions; only the user lists all of them and answers. */
export function decisionApi(desk: DecisionDesk, isUser: (request: Request) => boolean) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const url = new URL(request.url);
    const user = () => identity.kind === 'operator' || isUser(request);
    try {
      return await dispatch({ desk, request, url, identity, valid, isUser: user });
    } catch (error) {
      if (error instanceof Revoked) return revoked();
      if (error instanceof DecisionMissing) return json({ error: error.message }, 404);
      if (error instanceof DecisionRefused)
        return json({ error: error.message, decision: error.decision }, 409);
      throw error;
    }
  };
}

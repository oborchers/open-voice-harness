import {
  DecisionMissing,
  DecisionRefused,
  parseDecisionAnswer,
  type Author,
  parseDecisionPut,
  parseDecisionRead,
  parseDecisionReport,
  parseDecisionShown,
  parseRecipientList,
  type Decisions,
  type Desk,
  type Reader,
  type Store,
} from '@ovh/core';
import {
  InvalidInput,
  parseId,
  type Decision,
  type DecisionEntries,
  type DecisionRead,
  type DecisionReport,
  type Order,
  type DecisionState,
  type Scheduler,
} from '@ovh/core/contracts';
import type { RequestIdentity } from './credentials';
import { author, body, deskRequest, json, ownPage, reader, type DeskCall } from './desk-call';

/** The decisions of the working folder that a server works in, as REST and MCP reach them. */
export interface DecisionDesk {
  decisions: Decisions;
  folder: string;
  /** What a screen shows, which a yes by voice counts on. */
  shown: Desk['shown'];
  /** Calls back after each change of a decision in the folder. */
  watch(changed: () => void): () => void;
  /** Times a waiting read. Without one a read returns at once. */
  scheduler?: Scheduler | undefined;
}

export function decisionDesk(store: Store, folder: string, scheduler?: Scheduler): DecisionDesk {
  return {
    decisions: store.workspace.decisions,
    folder,
    shown: (...report) => store.workspace.desk.shown(...report),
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

interface Call extends DeskCall {
  desk: DecisionDesk;
}

function list(call: Call): Response {
  if (!ownPage(call)) return json({ error: 'Only the user lists all decisions' }, 403);
  const { desk, url } = call;
  const wanted = url.searchParams.getAll('state');
  if (!wanted.every((state) => states.has(state)))
    throw new InvalidInput(`Invalid state: field state must be one of: ${[...states].join(', ')}`);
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

async function put(call: Call): Promise<Response> {
  const input = parseDecisionPut(await body(call));
  return json(call.desk.decisions.put(call.desk.folder, input, author(call)));
}

async function answer(call: Call, id: string): Promise<Response> {
  if (!call.isUser()) return json({ error: 'Only the user answers' }, 403);
  const input = parseDecisionAnswer(await body(call));
  return json(call.desk.decisions.answer(call.desk.folder, id, input));
}

async function shown(call: Call, id: string): Promise<Response> {
  if (!call.isUser()) return json({ error: 'Only the user reports what a screen shows' }, 403);
  const input = parseDecisionShown(await body(call));
  call.desk.shown(call.desk.folder, id, input);
  return json(input);
}

/** A report names a decision, or an order that the log handed to the reporter. */
export function reportOn(
  { decisions, folder }: DecisionDesk,
  id: string,
  input: DecisionReport,
  by: Author,
): Decision | Order {
  if (id.startsWith('ord_'))
    return decisions.orders.report(folder, parseId('ord', id), input, by.principal);
  return decisions.report(folder, parseId('dec', id), input, by);
}

async function report(call: Call, id: string): Promise<Response> {
  const input = parseDecisionReport(await body(call));
  if (input.id && input.id !== id) throw new InvalidInput('The decision IDs differ');
  return json(reportOn(call.desk, id, input, author(call)));
}

/** Who orders can reach: the user sees every name, a sender the list of its credential. */
async function recipients(call: Call): Promise<Response | undefined> {
  const { decisions, folder } = call.desk;
  if (call.request.method === 'GET')
    return json({ recipients: decisions.orders.recipients(folder, reader(call).principal) });
  if (call.request.method !== 'PUT') return;
  if (ownPage(call)) return json({ error: 'Only a sender lists recipients' }, 403);
  const { recipients: list } = parseRecipientList(await body(call));
  const { principal } = author(call);
  return json({ recipients: decisions.orders.setRecipients(folder, principal, list) });
}

function dispatch(call: Call): Response | Promise<Response | undefined> | undefined {
  const { method } = call.request;
  const path = call.url.pathname;
  if (path === '/v1/recipients') return recipients(call);
  if (path === '/v1/decisions') {
    if (method === 'GET') return list(call);
    return method === 'POST' ? put(call) : undefined;
  }
  if (method === 'GET' && path === '/v1/decisions/entries') return entries(call);
  const match = /^\/v1\/decisions\/([^/]+)(\/answer|\/report|\/shown)?$/.exec(path);
  if (!match) return;
  const [, named, action] = match;
  if (method === 'POST' && action === '/report') return report(call, named!);
  const id = parseId('dec', named!);
  if (method === 'GET' && !action)
    return json(call.desk.decisions.get(call.desk.folder, id, reader(call)));
  if (method !== 'POST' || !action) return;
  return action === '/shown' ? shown(call, id) : answer(call, id);
}

/** Senders put, read and report decisions; only the user lists, sees and answers them. */
export function decisionApi(desk: DecisionDesk, isUser: (request: Request) => boolean) {
  return (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const url = new URL(request.url);
    // Any other path is answered at once, without another step of the promise chain.
    if (!/^\/v1\/(decisions|recipients)/.test(url.pathname)) return;
    return deskRequest({ request, url, identity, valid }, isUser, async (call) => {
      try {
        return await dispatch({ ...call, desk });
      } catch (error) {
        if (error instanceof DecisionMissing) return json({ error: error.message }, 404);
        if (error instanceof DecisionRefused)
          return json({ error: error.message, decision: error.decision }, 409);
        throw error;
      }
    });
  };
}

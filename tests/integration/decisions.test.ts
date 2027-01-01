/**
 * A script plays the adapter between a register of open points and OVH, over REST and MCP, while
 * the user answers as the browser does. No model is asked anywhere.
 */
import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type {
  Decision,
  DecisionEntries,
  DecisionList,
  DecisionPut,
  DecisionPutResult,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { provider } from './live-tool-helper';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const point: DecisionPut = {
  key: 'register/W-12',
  form: 'choice',
  question: 'Which floor tiles do we order?',
  topic: 'Kitchen renovation',
  options: [
    { id: 'A', label: 'Grey' },
    { id: 'B', label: 'White' },
  ],
  sender: 'website',
  needs_confirmation: true,
  source_revision: '2027-01-01T08:00:00Z 0',
};
const release: DecisionPut = {
  key: 'register/W-13',
  form: 'approval',
  question: 'Send the order?',
  options: [
    { id: 'A', label: 'Send' },
    { id: 'B', label: 'Do not send' },
  ],
  approval: { action: 'send this mail', recipients: ['supplier@example.com'], text: 'Hello' },
  needs_confirmation: true,
};

interface Reply<T> {
  status: number;
  body: T;
}

/** The tokens of one installation. A restart keeps them. */
const tokens = (options: ReturnType<typeof workspace>) => ({
  adapter: createToken(options, 'adapter'),
  stranger: createToken(options, 'stranger'),
});

function serve(options = workspace(), { adapter, stranger } = tokens(options)) {
  const openai = provider();
  const modelRequests: string[] = [];
  const offline = (url: unknown) => {
    modelRequests.push(String(url));
    return Promise.reject(new Error('No model in this test'));
  };
  const app = start(options, {
    liveSockets: openai.factory,
    liveHttp: offline,
    textModelHttp: offline,
  });
  let open = true;
  const close = () => {
    if (open) app.close();
    open = false;
  };
  cleanup.push(close);
  const origin = new URL(app.url).origin;
  async function call<T>(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(new URL(path, app.url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T } satisfies Reply<T>;
  }
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const agent = <T>(path: string, body?: unknown) => call<T>(path, body, as(adapter));
  const other = <T>(path: string, body?: unknown) => call<T>(path, body, as(stranger));
  const user = <T>(path: string, body?: unknown) => call<T>(path, body, { origin });
  let requests = 0;
  const answer = (id: string, input: object) =>
    user<Decision>(`/v1/decisions/${id}/answer`, {
      revision: 1,
      kind: 'answer',
      request_id: `answer-${++requests}-${crypto.randomUUID()}`,
      ...input,
    });
  const entries = async (after: number, extra = '') =>
    (await agent<DecisionEntries>(`/v1/decisions/entries?after=${after}${extra}`)).body;
  const report = (id: string, input: object) =>
    agent<Decision>(`/v1/decisions/${id}/report`, input);
  const tool = async (name: string, args: object, token = adapter) => {
    const { result } = await rpc(app.url, 'tools/call', { name, arguments: args }, true, as(token));
    return { isError: result['isError'], content: result['structuredContent'] as never };
  };
  return {
    app,
    options,
    tokens: { adapter, stranger },
    close,
    openai,
    modelRequests,
    call,
    agent,
    other,
    user,
    answer,
    entries,
    report,
    tool,
    as,
    async preview(enabled: boolean) {
      const response = await fetch(new URL('/v1/settings/canvas', app.url), {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      expect(response.status).toBe(200);
    },
  };
}
async function ready(options = workspace()) {
  const server = serve(options);
  await server.preview(true);
  return server;
}
type Server = Awaited<ReturnType<typeof ready>>;

const put = (server: Server, input: DecisionPut) =>
  server.agent<DecisionPutResult>('/v1/decisions', input);

test('the adapter puts a point, waits for the answer, confirms and closes the work', async () => {
  const server = await ready();
  const first = await put(server, point);
  expect(first).toMatchObject({
    status: 200,
    body: { decision: { state: 'open', revision: 1 }, topics: [] },
  });
  const { id } = first.body.decision;
  // Sending the same point again changes nothing.
  expect((await put(server, point)).body.decision).toEqual(first.body.decision);

  const waiting = server.entries(0, '&wait_seconds=20');
  await Bun.sleep(50);
  expect((await server.answer(id, { option_ids: ['A'], text: 'Matt' })).body.state).toBe(
    'submitted',
  );
  const log = await waiting;
  expect(log.entries).toMatchObject([
    {
      decision_id: id,
      key: point.key,
      kind: 'answer',
      revision: 1,
      option_ids: ['A'],
      text: 'Matt',
      channel: 'hand',
      source_revision: point.source_revision,
    },
  ]);
  const entry = log.entries[0]!.seq;
  expect((await server.report(id, { kind: 'confirmed', entry, revision: 1 })).body.state).toBe(
    'answered',
  );
  // The register refuses to take a second answer over: the report names the current one.
  expect(await server.report(id, { kind: 'done', entry: entry + 5, revision: 1 })).toMatchObject({
    status: 409,
    body: { error: 'This is not the current answer', decision: { state: 'answered' } },
  });
  const done = { kind: 'done', entry, revision: 1, request_id: 'done-W-12' };
  const once = await server.report(id, done);
  expect(await server.report(id, done)).toEqual(once);
  expect((await server.entries(log.after)).entries.map(({ kind }) => kind)).toEqual([
    'confirmed',
    'done',
  ]);
  const list = (await server.user<DecisionList>('/v1/decisions?state=done')).body;
  expect(list.decisions.map((found) => found.id)).toEqual([id]);
  expect(server.modelRequests).toEqual([]);
  expect(server.openai.requests).toEqual([]);
});

test('an open question without form or options is put over MCP and answered in words', async () => {
  const server = await ready();
  const question = { key: 'hall', question: 'Which colour should the hall get?' };
  const made = await server.tool('decision_put', {
    ...question,
    details: [{ label: 'Area', value: '12 square metres' }],
  });
  const { decision } = made.content as DecisionPutResult;
  expect(decision.content.form).toBe('choice');
  expect((await server.answer(decision.id, { text: 'A warm white' })).body.state).toBe('answered');
  expect((await server.entries(0)).entries).toMatchObject([{ text: 'A warm white' }]);
});

test('many options with long names pass MCP and REST, and unfit names are refused', async () => {
  const server = await ready();
  const long = 'n'.repeat(100);
  const options = Array.from({ length: 100 }, (_, index) => ({
    id: index ? `sample-${index}` : long,
    label: `Sample ${index}`,
  }));
  const question = { key: 'samples', form: 'multiple', question: 'Which samples do we keep?' };
  const made = await server.tool('decision_put', { ...question, options });
  const { id } = (made.content as DecisionPutResult).decision;
  expect((await server.answer(id, { option_ids: [long, 'sample-99'] })).body.answer).toMatchObject({
    option_ids: [long, 'sample-99'],
  });
  for (const name of ['', `${long}n`]) {
    const refused = { ...question, options: [{ id: name, label: 'Sample' }] };
    expect((await server.agent('/v1/decisions', refused)).status).toBe(400);
    expect((await server.answer(id, { option_ids: [name] })).status).toBe(400);
  }
});

test('only the user answers, and a sender reads only its own decisions', async () => {
  const server = await ready();
  const { id } = (await put(server, release)).body.decision;
  const path = `/v1/decisions/${id}/answer`;
  const yes = { revision: 1, kind: 'answer', option_ids: ['A'], request_id: 'r' };
  expect((await server.agent(path, yes)).status).toBe(403);
  // A local program without a token is no user either: it does not come from the browser.
  expect((await server.call(path, yes)).status).toBe(403);
  expect((await server.agent('/v1/decisions')).status).toBe(403);
  expect((await server.call('/v1/decisions')).status).toBe(403);
  // A page of OVH without sign-in reads from its own server without naming an origin.
  const page = { 'sec-fetch-site': 'same-origin' };
  expect((await server.call('/v1/decisions', undefined, page)).status).toBe(200);
  // Another sender that hits the key learns nothing of the decision.
  const taken = { error: 'Another sender uses this key' };
  expect(await server.other('/v1/decisions', release)).toEqual({ status: 409, body: taken });
  expect(await server.tool('decision_put', release, server.tokens.stranger)).toEqual({
    isError: true,
    content: taken as never,
  });
  // There is no tool to answer with.
  const call = { name: 'decision_answer', arguments: { id, ...yes } };
  const refused = await rpc(
    server.app.url,
    'tools/call',
    call,
    true,
    server.as(server.tokens.adapter),
  );
  expect(refused.error?.code).toBe(-32602);
  expect((await server.other(`/v1/decisions/${id}`)).status).toBe(404);
  expect((await server.other<DecisionEntries>('/v1/decisions/entries')).body.entries).toEqual([]);
  expect(
    (await server.other(`/v1/decisions/${id}/report`, { kind: 'closed', reason: 'withdrawn' }))
      .status,
  ).toBe(404);
  expect((await server.agent(`/v1/decisions/${id}`)).status).toBe(200);
});

test('an approval holds for what was shown and dies with a changed recipient', async () => {
  const server = await ready();
  const { decision } = (await put(server, release)).body;
  const shown = { shown_by: 'screen', shown_at: '2027-01-02T08:00:00.000Z' };
  const yes = { option_ids: ['A'], fingerprint: decision.fingerprint, shown_revision: 1, ...shown };
  expect((await server.answer(decision.id, { option_ids: ['A'] })).status).toBe(400);
  const approved = await server.answer(decision.id, yes);
  expect(approved.body.state).toBe('submitted');
  const changed = await put(server, {
    ...release,
    approval: { ...release.approval!, recipients: ['other@example.com'] },
  });
  expect(changed.body.decision).toMatchObject({ state: 'open', revision: 2 });
  expect(changed.body.decision.fingerprint).not.toBe(decision.fingerprint);
  expect(await server.answer(decision.id, yes)).toMatchObject({
    status: 409,
    body: { error: 'The question has changed' },
  });
  // The approval of the old content was never sent on.
  expect((await server.entries(0)).entries).toEqual([]);
});

test('a rejection opens the point again, and a point closed elsewhere is no approval', async () => {
  const server = await ready();
  const { id } = (await put(server, point)).body.decision;
  const answered = await server.answer(id, { option_ids: ['B'] });
  const entry = answered.body.answer!.seq;
  const rejected = await server.report(id, {
    kind: 'rejected',
    entry,
    revision: 1,
    text: 'The register moved on',
  });
  expect(rejected.body).toMatchObject({ state: 'open', report: 'The register moved on' });
  const closed = await server.report(id, {
    kind: 'closed',
    reason: 'answered_elsewhere',
    text: 'Take the white ones',
  });
  expect(closed.body).toMatchObject({
    state: 'closed',
    closed_reason: 'answered_elsewhere',
    report: 'Take the white ones',
  });
  expect(closed.body.answer).toBeUndefined();
  expect((await server.answer(id, { option_ids: ['A'] })).status).toBe(409);
});

test('decisions and their log survive a restart while the adapter waits', async () => {
  const options = workspace();
  const before = await ready(options);
  const { id } = (await put(before, point)).body.decision;
  await before.answer(id, { option_ids: ['A'] });
  const read = await before.entries(0);
  const waiting = before.entries(read.after, '&wait_seconds=20').catch(() => 'cut off');
  await Bun.sleep(50);
  before.close();
  await waiting;
  const after = serve(options, before.tokens);
  expect((await after.entries(0)).entries).toEqual(read.entries);
  expect((await after.agent<Decision>(`/v1/decisions/${id}`)).body).toMatchObject({
    state: 'submitted',
    passed_on: true,
  });
});

test('a waiting read ends empty after its time, and a broken query is refused', async () => {
  const server = await ready();
  expect(await server.entries(0, '&wait_seconds=1')).toEqual({
    entries: [],
    after: 0,
    more: false,
  });
  for (const query of ['after=x', 'after=', 'wait_seconds=26', 'reply_to='])
    expect((await server.agent(`/v1/decisions/entries?${query}`)).status).toBe(400);
  expect((await server.user('/v1/decisions?state=gone')).status).toBe(400);
  expect((await server.user('/v1/decisions?cursor=0')).status).toBe(400);
  expect((await server.agent('/v1/decisions/nothing')).status).toBe(400);
  expect((await server.agent(`/v1/decisions/dec_${'0'.repeat(26)}`)).status).toBe(404);
  const { id } = (await put(server, point)).body.decision;
  const other = `dec_${'0'.repeat(26)}`;
  expect((await server.report(id, { id: other, kind: 'closed', reason: 'withdrawn' })).status).toBe(
    400,
  );
});

test('an agent puts, reads and reports the same decisions over MCP', async () => {
  const server = await ready();
  const { result } = await rpc(server.app.url, 'tools/list');
  const names = (result['tools'] as { name: string }[]).map(({ name }) => name);
  for (const name of ['decision_put', 'decision_read', 'decision_report'])
    expect(names).toContain(name);

  const made = await server.tool('decision_put', { ...point, needs_confirmation: false });
  const { id } = (made.content as DecisionPutResult).decision;
  const waiting = server.tool('decision_read', { after: 0, wait_seconds: 20 });
  await Bun.sleep(50);
  await server.answer(id, { option_ids: ['B'] });
  const log = (await waiting).content as DecisionEntries;
  expect(log.entries.map(({ option_ids }) => option_ids)).toEqual([['B']]);
  const one = (await server.tool('decision_read', { id })).content as Decision;
  expect(one).toMatchObject({ state: 'answered', passed_on: true });
  const entry = log.entries[0]!.seq;
  const done = await server.tool('decision_report', { id, kind: 'done', entry, revision: 1 });
  expect(done.content as Decision).toMatchObject({ state: 'done' });

  expect(await server.tool('decision_put', { ...point, form: 'fields' })).toMatchObject({
    isError: true,
    content: { error: 'The form fields needs fields' },
  });
  expect(await server.tool('decision_report', { id, kind: 'closed' })).toMatchObject({
    isError: true,
    content: { error: 'closed needs a reason' },
  });
  expect(await server.tool('decision_report', { kind: 'closed', reason: 'withdrawn' })).toEqual({
    isError: true,
    content: { error: 'id is required' } as never,
  });
  expect(
    await server.tool('decision_report', { id, kind: 'closed', reason: 'withdrawn' }),
  ).toMatchObject({ isError: true, content: { error: 'The decision is done' } });
  expect(await server.tool('decision_read', { id }, createToken(server.options, 'late'))).toEqual({
    isError: true,
    content: { code: 'not_found', error: 'Decision not found' } as never,
  });
});

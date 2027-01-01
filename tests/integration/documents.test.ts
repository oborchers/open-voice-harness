/** A sender puts a briefing down, the user sees it, it is finished and gone everywhere. */
import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type { Document, DocumentList, DocumentPutResult } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const brief = {
  series: 'morning-brief',
  edition: '2027-01-02',
  title: 'Morning briefing',
  text: 'The tiler starts at nine.',
};

async function serve() {
  const options = workspace();
  const sender = createToken(options, 'chief');
  const stranger = createToken(options, 'stranger');
  const app = start(options);
  cleanup.push(() => app.close());
  const origin = new URL(app.url).origin;
  const enabled = await fetch(new URL('/v1/settings/canvas', app.url), {
    method: 'PUT',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  expect(enabled.status).toBe(200);
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  async function call<T>(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(new URL(path, app.url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }
  const tool = async (name: string, args: object, token = sender) => {
    const { result } = await rpc(app.url, 'tools/call', { name, arguments: args }, true, as(token));
    return { isError: result['isError'], content: result['structuredContent'] as never };
  };
  return {
    app,
    call,
    tool,
    sender: <T>(path: string, body?: unknown) => call<T>(path, body, as(sender)),
    other: <T>(path: string, body?: unknown) => call<T>(path, body, as(stranger)),
    user: <T>(path: string, body?: unknown) => call<T>(path, body, { origin }),
    page: <T>(path: string) => call<T>(path, undefined, { 'sec-fetch-site': 'same-origin' }),
    stranger,
  };
}

test('the sender puts it down, the user sees it and says seen', async () => {
  const server = await serve();
  const made = await server.sender<DocumentPutResult>('/v1/documents', brief);
  expect(made).toMatchObject({ status: 200, body: { document: { state: 'current' } } });
  const { id } = made.body.document;
  const items = () => server.page<{ items: { ref: string }[] }>('/v1/canvas');
  expect((await items()).body.items.map(({ ref }) => ref)).toEqual([id]);
  expect((await server.page<DocumentList>('/v1/documents')).body.documents).toMatchObject([
    { id, sender: 'chief', text: brief.text },
  ]);
  expect((await server.page<Document>(`/v1/documents/${id}`)).body.title).toBe(brief.title);
  expect((await server.other<DocumentList>('/v1/documents')).body.documents).toEqual([]);
  expect((await server.other(`/v1/documents/${id}`)).status).toBe(404);
  const issue = { series: brief.series, edition: brief.edition };
  const path = `/v1/documents/${id}/finish`;
  expect((await server.other(path, issue)).status).toBe(404);
  expect(await server.user<Document>(path, issue)).toMatchObject({
    status: 200,
    body: { state: 'finished' },
  });
  expect((await server.page<DocumentList>('/v1/documents')).body.documents).toEqual([]);
  expect((await items()).body.items).toEqual([]);
  expect(
    (await server.sender<DocumentList>(`/v1/documents?series=${brief.series}`)).body.documents,
  ).toMatchObject([{ state: 'finished' }]);
});

test('requests that do not fit are refused', async () => {
  const server = await serve();
  const { id } = (await server.sender<DocumentPutResult>('/v1/documents', brief)).body.document;
  expect(await server.other('/v1/documents', { ...brief, edition: 'x' })).toEqual({
    status: 409,
    body: { error: 'Another sender uses this series' },
  });
  expect((await server.sender('/v1/documents', { series: 'x' })).status).toBe(400);
  expect((await server.sender(`/v1/documents?id=${id}`)).status).toBe(400);
  const issue = { series: brief.series, edition: brief.edition };
  const wrong = `doc_${'0'.repeat(26)}`;
  expect((await server.sender(`/v1/documents/${id}/finish`, { ...issue, id: wrong })).status).toBe(
    400,
  );
  expect((await server.sender(`/v1/documents/${wrong}/finish`, issue)).status).toBe(404);
  expect((await server.sender('/v1/documents/nothing')).status).toBe(400);
  expect((await server.sender(`/v1/documents/${id}/finish`)).status).toBe(404);
});

test('an agent publishes, reads and finishes over MCP', async () => {
  const server = await serve();
  const { result } = await rpc(server.app.url, 'tools/list');
  const names = (result['tools'] as { name: string }[]).map(({ name }) => name);
  for (const name of ['document_put', 'document_read', 'document_finish'])
    expect(names).toContain(name);

  const made = (await server.tool('document_put', brief)).content as DocumentPutResult;
  const { id } = made.document;
  expect((await server.tool('document_read', { id })).content).toMatchObject({ id });
  expect((await server.tool('document_read', {})).content).toMatchObject({
    documents: [{ id }],
  });
  expect(await server.tool('document_read', { id }, server.stranger)).toEqual({
    isError: true,
    content: { code: 'not_found', error: 'Document not found' } as never,
  });
  expect(await server.tool('document_put', brief, server.stranger)).toMatchObject({
    isError: true,
    content: { error: 'Another sender uses this series' },
  });
  const issue = { series: brief.series, edition: brief.edition };
  expect((await server.tool('document_finish', issue)).content).toMatchObject({
    id,
    state: 'finished',
  });
  expect((await server.tool('document_read', {})).content).toMatchObject({ documents: [] });
});

/** A sender puts down what a decision rests on, without a conversation, and OVH keeps it. */
import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import type {
  CanvasResult,
  Decision,
  Document,
  DocumentList,
  DocumentPutResult,
  FileDownloadTicket,
  FileUploadTicket,
  UploadedFile,
} from '@ovh/core/contracts';
import { sweepBasis } from '../../packages/server/src/bootstrap/basis-retention';
import { BasisFiles } from '../../packages/server/src/platform/basis-files';
import { startTestRuntime as start } from '../fixtures/runtime';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const day = 24 * 60 * 60 * 1000;
const pdf = Buffer.from('%PDF-1.7\nan invented offer');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const declared = {
  basis: true,
  name: 'offer.pdf',
  media_type: 'application/pdf',
  size: pdf.length,
  sha256: sha(pdf),
};

async function serve() {
  const options = workspace();
  const sender = createToken(options, 'chief');
  const stranger = createToken(options, 'stranger');
  const app = start(options);
  cleanup.push(() => app.close());
  const origin = new URL(app.url).origin;
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const send = (path: string, headers: Record<string, string>, body?: unknown, method?: string) =>
    fetch(new URL(path, app.url), {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const page = (path: string) => send(path, { 'sec-fetch-site': 'same-origin' });
  await send('/v1/settings/canvas', { origin }, { enabled: true }, 'PUT');
  const mine = <T>(path: string, body?: unknown) =>
    send(path, as(sender), body).then((response) => response.json() as Promise<T>);
  const other = (path: string) => send(path, as(stranger));
  const tool = async (name: string, args: object) => {
    const { result } = await rpc(
      app.url,
      'tools/call',
      { name, arguments: args },
      true,
      as(sender),
    );
    return result['structuredContent'] as never;
  };
  async function upload(extra: object = {}) {
    const ticket = await mine<FileUploadTicket>('/v1/files', { ...declared, ...extra });
    const sent = await fetch(ticket.upload_url!, { method: 'POST', body: pdf });
    expect((await sent.json()) as UploadedFile).toMatchObject({ file_id: ticket.file_id });
    return ticket.file_id;
  }
  const folder = sha(Buffer.from(options.cwd)).slice(0, 32);
  const files = new BasisFiles(join(options.home, 'state/basis-files', folder));
  const sweep = (days: number) =>
    sweepBasis({
      store: app.store,
      folder: options.cwd,
      files,
      now: () => Date.now() + days * day,
    });
  const shown = async () =>
    ((await (await page('/v1/canvas')).json()) as CanvasResult).items.map(({ ref }) => ref);
  const sheets = async () =>
    ((await (await page('/v1/documents')).json()) as DocumentList).documents;
  const { home } = options;
  return { app, home, send, page, mine, other, tool, upload, files, sweep, shown, sheets };
}

const ask = (refs: string[]) => ({
  key: 'offer',
  question: 'Do we take the offer?',
  ...(refs.length ? { refs } : {}),
});

test('a file for the folder is read by its sender and the user alone', async () => {
  const server = await serve();
  const id = await server.upload();
  // Nothing of it belongs to a conversation, so nothing opens and nothing is announced.
  expect(existsSync(join(server.home, 'state/attachments'))).toBe(false);

  const mine = await server.tool('file_download', { file_id: id });
  expect(mine).toMatchObject({ file_id: id, name: 'offer.pdf', sender: 'chief' });
  expect(mine).not.toHaveProperty('conversation_id');
  const { download_url } = mine as unknown as FileDownloadTicket;
  expect(Buffer.from(await (await fetch(download_url)).arrayBuffer())).toEqual(pdf);

  expect((await server.other(`/v1/files/${id}`)).status).toBe(404);
  expect((await server.other(`/v1/files/${id}/content`)).status).toBe(404);
  const own = await server.page(`/v1/files/${id}/content`);
  expect(own.headers.get('content-type')).toBe('application/pdf');
  expect(Buffer.from(await own.arrayBuffer())).toEqual(pdf);
  expect((await server.page(`/v1/files/${id}`)).status).toBe(200);
  // A page that names its origin instead, as a browser does for a request of its own.
  const origin = new URL(server.app.url).origin;
  expect((await server.send(`/v1/files/${id}/content`, { origin })).status).toBe(200);
});

test('a file that a question rests on lies on the workbench under its name', async () => {
  const server = await serve();
  const id = await server.upload();
  const { decision } = await server.mine<{ decision: Decision }>('/v1/decisions', ask([id]));
  const { items } = await server.mine<CanvasResult>('/v1/canvas/commands', {
    action: 'open',
    class: 'bench',
    ref: decision.id,
  });
  expect(items[0]!.parts).toMatchObject([{ part: id, title: 'offer.pdf' }]);
});

test('basis and a conversation exclude each other', async () => {
  const server = await serve();
  const conversation_id = `conv_${'0'.repeat(26)}`;
  const refused = await server.mine<{ error: string }>('/v1/files', {
    ...declared,
    conversation_id,
  });
  expect(refused.error).toStartWith('Send basis or conversation_id, not both');
});

test('a basis sheet never shows on its own, also not before the decision', async () => {
  const server = await serve();
  const put = () =>
    server.mine<DocumentPutResult>('/v1/documents', {
      series: 'offer',
      edition: '1',
      basis: true,
      text: 'Two offers compared.',
    });
  const { id } = (await put()).document;
  expect(await server.shown()).toEqual([]);
  expect(await server.sheets()).toMatchObject([{ id, basis: true }]);

  const { decision } = await server.mine<{ decision: Decision }>('/v1/decisions', ask([id]));
  expect(await server.shown()).toEqual([decision.id]);
  // The question drops the sheet: it stays out of sight and goes after the usual time.
  await server.mine('/v1/decisions', ask([]));
  expect(await server.sheets()).toMatchObject([{ id, basis: true }]);
  expect(await server.shown()).toEqual([decision.id]);
  server.sweep(0);
  server.sweep(29);
  expect((await server.sheets()).length).toBe(1);
  server.sweep(31);
  expect(await server.sheets()).toEqual([]);
});

test('a sheet that a decision of its sender names does not count on its own', async () => {
  const server = await serve();
  const { id } = (
    await server.mine<DocumentPutResult>('/v1/documents', { text: 'Numbers of the offer.' })
  ).document;
  expect(await server.shown()).toEqual([id]);
  const { decision } = await server.mine<{ decision: Decision }>('/v1/decisions', ask([id]));
  expect(await server.shown()).toEqual([decision.id]);
  const read = (await (await server.page(`/v1/documents/${id}`)).json()) as Document;
  expect(read.basis).toBe(true);
});

test('a file of an older sheet stays while a question still names that sheet', async () => {
  const server = await serve();
  const plan = await server.upload();
  const put = (edition: string, refs: string[]) =>
    server.mine<DocumentPutResult>('/v1/documents', {
      series: 'plan',
      edition,
      text: `Plan ${edition}`,
      refs,
    });
  const { id } = (await put('1', [plan])).document;
  await server.mine('/v1/decisions', ask([id]));
  await put('2', []);
  server.sweep(0);
  server.sweep(31);
  expect(server.files.ids()).toEqual([plan]);
});

test('a file stays while something names it and goes 30 days after', async () => {
  const server = await serve();
  const named = await server.upload();
  const inSheet = await server.upload({ name: 'plan.pdf' });
  const loose = await server.upload({ name: 'draft.pdf' });
  await server.mine('/v1/decisions', ask([named]));
  const { id } = (
    await server.mine<DocumentPutResult>('/v1/documents', { text: 'The plan.', refs: [inSheet] })
  ).document;
  server.sweep(0);
  server.sweep(31);
  expect(server.files.ids().sort()).toEqual([named, inSheet].sort());
  expect(server.files.get(loose)).toBeUndefined();

  await server.mine(`/v1/documents/${id}/finish`, { id });
  const { decision } = await server.mine<{ decision: Decision }>('/v1/decisions', ask([named]));
  const withdrawn = { kind: 'closed', reason: 'withdrawn' };
  await server.mine(`/v1/decisions/${decision.id}/report`, withdrawn);
  server.sweep(32);
  expect(server.files.ids().length).toBe(2);
  server.sweep(63);
  expect(server.files.ids()).toEqual([]);
});

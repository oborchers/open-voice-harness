import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import type { FileDownloadTicket, FileUploadTicket, JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { post } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  setSystemTime();
  spies.splice(0).forEach((spy) => spy.mockRestore());
  for (const close of cleanup.splice(0).reverse()) close();
});

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(2000)]);
const pdf = Buffer.concat([
  Buffer.from('%PDF-1.7\n'),
  Buffer.from([0, 255, 128]),
  randomBytes(900),
]);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Declared = { conversation_id: string } & Record<string, JsonValue>;
const declare = (conversation: string, bytes: Uint8Array, type: string): Declared => ({
  conversation_id: conversation,
  name: type === 'application/pdf' ? 'report.pdf' : 'photo.png',
  media_type: type,
  size: bytes.length,
  sha256: sha(bytes),
});

function app(
  options = workspace('[profile.attachments]\nmaxBytes=4096\n'),
  token = createToken(options, 'content-agent'),
) {
  const runtime = start(options);
  let open = true;
  const close = () => {
    if (open) runtime.close();
    open = false;
  };
  cleanup.push(close);
  const auth = { Authorization: `Bearer ${token}` };
  const rest = (path: string, body?: JsonValue, headers: Record<string, string> = {}) =>
    fetch(new URL(path, runtime.url), {
      method: body ? 'POST' : 'GET',
      headers: { ...auth, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  /** One tool call over the July protocol, or over the classic one. */
  const tool = async (name: string, args: JsonValue, classic = false) => {
    const params = { name, arguments: args };
    const response = classic
      ? await rest(
          'mcp',
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params },
          { Accept: 'application/json, text/event-stream' },
        )
      : await post(runtime.url, 'tools/call', params, false, auth);
    const body = (await response.json()) as {
      result?: { structuredContent: Record<string, JsonValue>; isError: boolean };
      error?: { message: string };
    };
    return {
      ...body.result?.structuredContent,
      ...(body.error ? { rpc: body.error.message } : {}),
    } as Record<string, JsonValue>;
  };
  const conversation = () => runtime.store.session(runtime.messages.ports.sessionId).conversationId;
  const stored = (id: string) => {
    const folder = join(options.home, 'state/attachments', id.replace('conv_', 'ses_'));
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };
  /** The user's own routes, which need no token here. */
  const user = async (path: string, method = 'GET') => {
    const response = await fetch(new URL(path, runtime.url), {
      method,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<unknown>;
  };
  const another = async () =>
    ((await user('v1/conversations', 'POST')) as { conversation: { id: string } }).conversation.id;
  return { options, runtime, token, rest, tool, user, another, conversation, stored, close };
}
type App = ReturnType<typeof app>;

async function ticket(s: App, input: Declared) {
  const made = (await s.tool('file_upload', input)) as unknown as FileUploadTicket;
  expect(made.upload_url).toBeDefined();
  return made as Required<FileUploadTicket>;
}
const send = (url: string, body: Buffer | ReadableStream, headers?: Record<string, string>) =>
  fetch(url, { method: 'POST', body: body as BodyInit, ...(headers ? { headers } : {}) });
const error = async (response: Response) => [
  response.status,
  ((await response.json()) as { error: string }).error,
];
const unknown = [404, 'Unknown or expired file address. Ask for a new one.'];

test('an image and a PDF go there and back unchanged over both MCP protocols and REST', async () => {
  const s = app();
  const conversation = s.conversation();
  const uploaders = [
    (input: Declared) => s.tool('file_upload', input),
    (input: Declared) => s.tool('file_upload', input, true),
    async (input: Declared) => (await s.rest('v1/files', input)).json() as Promise<unknown>,
  ];
  const downloaders = [
    (file: string) => s.tool('file_download', { conversation_id: conversation, file_id: file }),
    (file: string) =>
      s.tool('file_download', { conversation_id: conversation, file_id: file }, true),
    async (file: string) =>
      (await s.rest(`v1/files/${file}?conversation_id=${conversation}`)).json() as Promise<unknown>,
  ];
  for (const [way, upload] of uploaders.entries())
    for (const [bytes, type] of [
      [png, 'image/png'],
      [pdf, 'application/pdf'],
    ] as const) {
      const made = (await upload(declare(conversation, bytes, type))) as Required<FileUploadTicket>;
      expect(made.upload_url.startsWith(`${s.runtime.url}v1/file-transfers/`)).toBe(true);
      const sent = await send(made.upload_url, bytes);
      expect(await sent.json()).toMatchObject({
        file_id: made.file_id,
        media_type: type,
        size: bytes.length,
      });
      const found = (await downloaders[way]!(made.file_id)) as FileDownloadTicket;
      expect(found).toMatchObject({
        media_type: type,
        size: bytes.length,
        sender: 'content-agent',
      });
      // A download address can be used again until it expires.
      for (let read = 0; read < 2; read++) {
        const got = await fetch(found.download_url);
        expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
        expect(got.headers.get('content-type')).toBe(type);
        expect(got.headers.get('x-content-type-options')).toBe('nosniff');
        expect(got.headers.get('content-disposition')).toStartWith('attachment;');
      }
    }
  // Uploading alone shows nothing.
  expect(await s.user(`v1/conversations/${conversation}`)).toMatchObject({ entries: [] });
});

test('a wrong size, hash or type leaves nothing on disk, and the same address takes a retry', async () => {
  const s = app();
  const conversation = s.conversation();
  const image = await ticket(s, declare(conversation, png, 'image/png'));
  const url = image.upload_url;
  expect(await error(await send(url, png.subarray(1)))).toEqual([
    400,
    `File size differs in field size: declared ${png.length} bytes, received ${png.length - 1}`,
  ]);
  const longer = Buffer.concat([png, Buffer.from('x')]);
  const tooLarge = [413, `File is larger than the declared ${png.length} bytes`];
  expect(await error(await send(url, longer))).toEqual(tooLarge);
  // Without a declared length the bytes are counted while they arrive.
  expect(await error(await send(url, new Blob([longer]).stream()))).toEqual(tooLarge);
  const other = Buffer.from(png);
  other[20] = other[20]! ^ 1;
  expect(await error(await send(url, other))).toEqual([
    400,
    'File SHA-256 differs from the declared value in field sha256',
  ]);
  for (const [bytes, type] of [
    [png, 'image/jpeg'],
    [pdf, 'image/png'],
  ] as const) {
    const wrong = await ticket(s, declare(conversation, bytes, type));
    expect(await error(await send(wrong.upload_url, bytes))).toEqual([
      400,
      'File content is not the type in field media_type',
    ]);
  }
  expect(s.stored(conversation)).toEqual([]);
  expect((await send(url, png)).status).toBe(200);
  expect(s.stored(conversation)).toEqual([image.file_id, `${image.file_id}.json`]);
});

test('refused declarations, expired and unknown addresses and foreign conversations', async () => {
  const s = app();
  const conversation = s.conversation();
  const valid = declare(conversation, png, 'image/png');
  expect((await s.tool('file_upload', { ...valid, size: 4097 }))['rpc']).toBe(
    'File exceeds the 4096 byte limit in field size',
  );
  expect((await s.tool('file_upload', { ...valid, media_type: 'text/x-script' }))['rpc']).toBe(
    'File media type is not allowed in field media_type',
  );
  const elsewhere = s.runtime.store.create(join(s.options.root, 'elsewhere'));
  const foreign = s.runtime.store.session(elsewhere.id).conversationId;
  const refused = await s.rest('v1/files', { ...valid, conversation_id: foreign });
  expect(await error(refused)).toEqual([404, 'Conversation not found']);
  expect(s.stored(foreign)).toEqual([]);

  const made = await ticket(s, valid);
  expect((await send(made.upload_url, png)).status).toBe(200);
  const lookup = { conversation_id: conversation, file_id: made.file_id };
  const found = (await s.tool('file_download', lookup)) as unknown as FileDownloadTicket;
  const second = await s.another();
  const missing = { conversation_id: second, file_id: made.file_id };
  expect(await s.tool('file_download', missing)).toMatchObject({ code: 'not_found' });
  expect(await error(await s.rest(`v1/files/${made.file_id}?conversation_id=${second}`))).toEqual([
    404,
    'File not found',
  ]);

  const late = await ticket(s, declare(conversation, pdf, 'application/pdf'));
  setSystemTime(new Date(Date.now() + 10 * 60 * 1000 + 1000));
  expect(await error(await send(late.upload_url, pdf))).toEqual(unknown);
  expect(await error(await fetch(found.download_url))).toEqual(unknown);
  setSystemTime();
  const guess = new URL(`v1/file-transfers/${'a'.repeat(43)}`, s.runtime.url).href;
  expect(await error(await send(guess, png))).toEqual(unknown);
  expect(await error(await fetch(guess))).toEqual(unknown);
  // An upload address gives nothing back, and a download address takes nothing.
  expect(await error(await fetch(made.upload_url))).toEqual(unknown);
  expect(await error(await send(found.download_url, png))).toEqual(unknown);
  expect(s.stored(conversation)).toHaveLength(2);
});

test('a deleted conversation takes its files and addresses with it', async () => {
  const s = app();
  const conversation = await s.another();
  const made = await ticket(s, declare(conversation, png, 'image/png'));
  expect((await send(made.upload_url, png)).status).toBe(200);
  const lookup = { conversation_id: conversation, file_id: made.file_id };
  const found = (await s.tool('file_download', lookup)) as unknown as FileDownloadTicket;
  const pending = await ticket(s, declare(conversation, pdf, 'application/pdf'));
  await s.another();
  await s.user(`v1/conversations/${conversation}`, 'DELETE');
  const gone = [404, 'Conversation not found'];
  expect(await error(await send(pending.upload_url, pdf))).toEqual(gone);
  expect(await error(await fetch(found.download_url))).toEqual(gone);
  expect(s.stored(conversation)).toEqual([]);
});

test('a repeat with the same key names one file, after a lost answer and after a restart', async () => {
  const s = app();
  const conversation = s.conversation();
  const input = { ...declare(conversation, png, 'image/png'), idempotency_key: 'post-image' };
  const first = await ticket(s, input);
  expect((await ticket(s, input)).file_id).toBe(first.file_id);
  expect((await s.tool('file_upload', { ...input, name: 'other.png' }))['rpc']).toContain(
    'Idempotency key reused',
  );
  const fromHeader = await s.rest('v1/files', declare(conversation, png, 'image/png'), {
    'Idempotency-Key': 'post-image',
  });
  expect(await fromHeader.json()).toMatchObject({ file_id: first.file_id });
  s.close();

  const restarted = app(s.options, s.token);
  const again = await ticket(restarted, input);
  expect(again.file_id).toBe(first.file_id);
  const old = first.upload_url.replace(s.runtime.url, restarted.runtime.url);
  expect(await error(await send(old, png))).toEqual(unknown);
  const stored: unknown = await (await send(again.upload_url, png)).json();
  // The answer got lost: sending again and asking again both find the one file.
  expect(await (await send(again.upload_url, png)).json()).toEqual(stored);
  expect(await restarted.tool('file_upload', input)).toEqual({
    file_id: first.file_id,
    conversation_id: conversation,
  });
  expect(restarted.stored(conversation)).toEqual([first.file_id, `${first.file_id}.json`]);
});

test('without a conversation a retry keeps its destination and never moves to another', async () => {
  const s = app();
  const first = await s.another();
  const unnamed: Record<string, JsonValue> = declare(first, png, 'image/png');
  delete unnamed['conversation_id'];
  const upload = { ...unnamed, idempotency_key: 'unnamed-file' };
  const text = { title: 'Draft', text: 'Wording', idempotency_key: 'unnamed-text' };
  const made = await s.tool('artifact_create', text);
  expect(made['conversation_id']).toBe(first);
  expect((await s.tool('file_upload', upload))['conversation_id']).toBe(first);
  const second = await s.another();
  s.close();

  const restarted = app(s.options, s.token);
  expect(await restarted.tool('artifact_create', text)).toMatchObject({
    artifact_id: made['artifact_id'],
    conversation_id: first,
  });
  expect((await restarted.tool('file_upload', upload))['conversation_id']).toBe(first);

  await restarted.user(`v1/conversations/${first}`, 'DELETE');
  const gone = 'Idempotency key belongs to deleted content';
  expect((await restarted.tool('artifact_create', text))['rpc']).toBe(gone);
  expect((await restarted.tool('file_upload', upload))['rpc']).toBe(gone);
  expect(restarted.stored(second)).toEqual([]);
  // A named conversation that is gone is still reported as missing.
  const named = { ...text, conversation_id: first };
  expect((await restarted.tool('artifact_create', named))['rpc']).toBe('Conversation not found');
});

function contents(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'attachments' ? [] : contents(path);
    return entry.isFile() ? [readFileSync(path, 'latin1')] : [];
  });
}

test('the secret of an address is in no record, event, log or error text', async () => {
  const logged: unknown[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    spies.push(spyOn(console, method).mockImplementation((...args) => void logged.push(args)));
  const s = app();
  const conversation = s.conversation();
  const made = await ticket(s, declare(conversation, png, 'image/png'));
  const answers = [await (await send(made.upload_url, png.subarray(1))).text()];
  // A foreign Origin is refused and audited with its path.
  const foreign = await send(made.upload_url, png, { Origin: 'https://elsewhere.example' });
  expect(foreign.status).toBe(403);
  answers.push(await foreign.text());
  answers.push(await (await send(made.upload_url, png)).text());
  const lookup = { conversation_id: conversation, file_id: made.file_id };
  const found = (await s.tool('file_download', lookup)) as unknown as FileDownloadTicket;
  await (await fetch(found.download_url)).arrayBuffer();
  setSystemTime(new Date(Date.now() + 10 * 60 * 1000 + 1000));
  answers.push(await (await fetch(found.download_url)).text());
  setSystemTime();
  s.close();

  const written = [...contents(s.options.root), ...answers, JSON.stringify(logged)].join('\n');
  expect(written).toContain('/v1/file-transfers/[redacted]');
  for (const url of [made.upload_url, found.download_url])
    expect(written).not.toContain(url.split('/').at(-1)!);
});

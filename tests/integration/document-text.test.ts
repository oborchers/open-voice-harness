import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import { conversationId } from '@ovh/core';
import type {
  ConversationAttachment,
  FileUploadTicket,
  ModelTurn,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { encryptedPdf, textPdf } from '../fixtures/documents';
import { post } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function app() {
  const options = workspace();
  const token = createToken(options, 'content-agent');
  const turns: ModelTurn[] = [];
  const runtime = start(options, {
    textModel: {
      turn(input: ModelTurn) {
        turns.push(structuredClone(input));
        return Promise.resolve({ text: 'Read.', toolCalls: [], finish: 'stop' as const });
      },
    },
  });
  cleanup.push(() => runtime.close());
  const session = runtime.messages.ports.sessionId;
  const conversation = conversationId(session);
  const base = `v1/conversations/${conversation}`;
  const send = (path: string, body: unknown, key: string) =>
    fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  /** The text kept beside an upload, or nothing when none was written. */
  const stored = (id: string) => {
    const path = join(options.home, 'state/attachments', session, `${id}.txt`);
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  };
  const upload = async (name: string, mediaType: string, bytes: Uint8Array) => {
    const data = Buffer.from(bytes).toString('base64');
    const response = await send(`${base}/attachments`, { name, mediaType, data }, name);
    expect(response.status).toBe(200);
    return { ...((await response.json()) as ConversationAttachment), data };
  };
  const ask = async (text: string, attachments: string[]) => {
    const response = await send(`${base}/messages`, { text, attachments }, text);
    const { id } = (await response.json()) as TypedMessage;
    const open = () => ['queued', 'running'].includes(runtime.store.typed.get(id)!.state);
    if (open())
      await new Promise<void>((resolve) => {
        const stop = runtime.store.subscribe(() => {
          if (open()) return;
          stop();
          resolve();
        });
      });
    return turns.at(-1)!;
  };
  const declare = async (file: Record<string, string | number>) => {
    const made = await post(
      runtime.url,
      'tools/call',
      { name: 'file_upload', arguments: file },
      false,
      { Authorization: `Bearer ${token}` },
    );
    const { result } = (await made.json()) as { result: { structuredContent: FileUploadTicket } };
    return result.structuredContent;
  };
  const forget = (id: string) =>
    rmSync(join(options.home, 'state/attachments', session, `${id}.txt`));
  return { runtime, turns, conversation, stored, forget, declare, upload, ask };
}

const html = new TextEncoder().encode('<h1>Forecast</h1><script>track()</script><p>Rain.</p>');
const read = (data: string) => Buffer.from(data, 'base64').toString();

test('a text model reads the text of an HTML upload and receives a PDF as the file', async () => {
  const s = app();
  const report = await s.upload('report.html', 'text/html', html);
  const paper = await s.upload('paper.pdf', 'application/pdf', textPdf('Total 42'));
  const scripts = await s.upload(
    'empty.html',
    'text/html',
    new TextEncoder().encode('<script>draw()</script>'),
  );
  // The upload answers only after its text is stored.
  expect(s.stored(report.id)).toBe('# Forecast\n\nRain.');
  expect(s.stored(paper.id)).toBe('[Page 1]\nTotal 42');
  expect(s.stored(scripts.id)).toBe('');

  for (const [text, attachments] of [
    ['Read these', [report.id, paper.id, scripts.id]],
    ['Read them again', []],
  ] as const) {
    const turn = await s.ask(text, [...attachments]);
    const [first, second, third] = turn.attachments!;
    expect(read(first!.data)).toBe('# Forecast\n\nRain.');
    expect(second!.data).toBe(paper.data);
    expect(read(third!.data)).toBe('[No readable text was found in this HTML file.]');
  }
});

test('file_upload stores the text too, and a file without any is accepted', async () => {
  const s = app();
  for (const [name, type, bytes, text] of [
    ['report.html', 'text/html', html, '# Forecast\n\nRain.'],
    ['locked.pdf', 'application/pdf', encryptedPdf(), ''],
    ['broken.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7 broken'), ''],
  ] as const) {
    const declared = {
      conversation_id: s.conversation,
      name,
      media_type: type,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      idempotency_key: name,
    };
    const { upload_url: url, file_id: id } = await s.declare(declared);
    const sent = await fetch(url!, { method: 'POST', body: Buffer.from(bytes) });
    expect(await sent.json()).toMatchObject({ file_id: id, size: bytes.length });
    expect(s.stored(id)).toBe(text);
    // As after a restart during the reading: the retried declaration reads the file again.
    s.forget(id);
    expect(await s.declare(declared)).toEqual({ file_id: id, conversation_id: s.conversation });
    // The answer arrives only once the text is there.
    expect(s.stored(id)).toBe(text);
  }
});

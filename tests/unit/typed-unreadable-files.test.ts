import { expect, test } from 'bun:test';
import type { ModelAttachmentSource, ModelConfig, ModelTurn } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { sdkModelProvider } from '@ovh/live';
import { modelTurn } from '../model-turn';

const openai: ModelConfig = { adapter: 'openai', model: 'gpt-6-luna', api: 'responses' };
const google: ModelConfig = { adapter: 'google', model: 'gemini-helium' };

function source(name: string, mediaType: string, historical = false): ModelAttachmentSource {
  return {
    attachment: {
      id: parseId('upl', `upl_${'1'.repeat(26)}`),
      conversationId: parseId('conv', `conv_${'1'.repeat(26)}`),
      kind: 'file',
      name,
      mediaType,
      reference: 'local attachment',
      size: 3,
    },
    external: {} as never,
    ...(historical && { historical }),
    load: () => 'YWJj',
  };
}

/** The body that the provider's SDK really sends. */
async function payload(config: ModelConfig, file: ModelAttachmentSource, turn = modelTurn()) {
  let body = '';
  const provider = sdkModelProvider({
    config: { ...config, stream: false },
    maxRetries: 0,
    key: () => Promise.resolve('fixture'),
    http: (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected serialized model request');
      body = init.body;
      return Promise.reject(new Error('Fixture stops after the request'));
    },
  });
  await provider.turnWithAttachments!(turn, new AbortController().signal, () => {}, [file]).catch(
    () => undefined,
  );
  expect(body).toContain('Do work');
  return body;
}

const delegation: ModelTurn = {
  ...modelTurn(),
  tools: [{ name: 'agent_submit', description: 'Submit', parameters: { type: 'object' } }],
};

test('a recording that the OpenAI text model cannot read goes out as name and type', async () => {
  for (const [name, mediaType] of [
    ['note.m4a', 'audio/mp4'],
    ['clip.webm', 'video/webm'],
    ['data.bin', 'application/octet-stream'],
  ] as const) {
    const body = await payload(openai, source(name, mediaType));
    expect(body).toContain(name);
    expect(body).toContain(mediaType);
    expect(body).toContain('You cannot hear, see or open this file here.');
    expect(body).toContain('in one sentence');
    expect(body).not.toContain('YWJj');
    expect(body).not.toContain('input_file');
  }
});

const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const anthropic: ModelConfig = { adapter: 'anthropic', model: 'claude-sonnet-5' };
const chat: ModelConfig = { ...openai, api: 'chat-completions' };
const router: ModelConfig = {
  adapter: 'openai-compatible',
  model: 'open-model',
  base_url: 'http://127.0.0.1:1/v1',
};

// The rows of the file matrix in docs/live-capabilities.md.
test('each text endpoint gets a file as bytes only when it takes the type', async () => {
  const endpoints = { responses: openai, chat, router, anthropic, google };
  const responses: ModelConfig = { ...router, api: 'responses' };
  const takes: [string, string, (keyof typeof endpoints)[]][] = [
    ['a.docx', docx, ['responses']],
    ['a.zip', 'application/zip', []],
    ['a.heic', 'image/heic', ['google']],
    ['a.svg', 'image/svg+xml', []],
    ['a.mov', 'video/quicktime', ['router', 'google']],
    ['a.mkv', 'video/x-matroska', []],
    ['a.mp3', 'audio/mpeg', ['chat', 'router', 'google']],
  ];
  for (const [name, mediaType, native] of takes)
    for (const [endpoint, config] of Object.entries({ ...endpoints, responses: openai })) {
      const body = await payload(config, source(name, mediaType));
      const sent = body.includes('YWJj');
      expect([name, endpoint, sent]).toEqual([
        name,
        endpoint,
        native.includes(endpoint as keyof typeof endpoints),
      ]);
      if (!sent) expect(body).toContain(name);
    }
  expect(await payload(responses, source('a.docx', docx))).not.toContain('YWJj');
});

test('a QuickTime video goes out under the name the provider lists', async () => {
  const body = await payload(google, source('a.mov', 'video/quicktime'));
  expect(body).toContain('"mimeType":"video/mov"');
});

test('a text file that is no UTF-8 goes out as name and type instead of failing', async () => {
  const latin = { ...source('umsatz.csv', 'text/csv'), load: () => 'R3L832U=' };
  const body = await payload(openai, latin);
  expect(body).toContain('umsatz.csv');
  expect(body).toContain('You cannot hear, see or open this file here.');
});

test('with agent_submit the unread file keeps the ID that hands it to an agent', async () => {
  const file = source('note.m4a', 'audio/mp4');
  const body = await payload(openai, file, delegation);
  expect(body).toContain(`agentAttachmentId\\":\\"${file.attachment.id}`);
  expect(body).toContain('pass agentAttachmentId to agent_submit');
});

test('an unread file of an earlier message asks for no new remark', async () => {
  const body = await payload(openai, source('note.m4a', 'audio/mp4', true));
  expect(body).toContain('You cannot hear, see or open this file here.');
  expect(body).not.toContain('in one sentence');
});

test('Gemini still receives its audio as bytes and gets the note only for other files', async () => {
  const heard = await payload(google, source('note.mp3', 'audio/mpeg'));
  expect(heard).toContain('"inlineData":{"mimeType":"audio/mpeg","data":"YWJj"}');
  expect(heard).not.toContain('You cannot hear');
  const unread = await payload(google, source('note.m4a', 'audio/mp4'));
  expect(unread).toContain('You cannot hear, see or open this file here.');
  expect(unread).not.toContain('inlineData');
});

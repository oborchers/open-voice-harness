import { expect, test } from 'bun:test';
import { internalEnvelope, effectiveConfig } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { AttachmentContent } from '@ovh/core/contracts';
import { modelMessages } from '../../packages/live/src/model-messages';
import { requireTextModel, typedModelRoute } from '../../packages/server/src/bootstrap/typed-model';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { scriptedAgent, launch, submission } from './agent-helper';
import { modelTurn } from '../model-turn';
import { rejects } from '../rejections';

function attachments(): AttachmentContent[] {
  return ['image', 'file'].map((kind) => ({
    attachment: {
      id: parseId('upl', `upl_${(kind === 'image' ? '1' : '2').repeat(26)}`),
      conversationId: parseId('conv', 'conv_' + '1'.repeat(26)),
      kind: kind as 'image' | 'file',
      name: kind === 'image' ? 'photo.png' : 'memo.pdf',
      mediaType: kind === 'image' ? 'image/png' : 'application/pdf',
      reference: 'local attachment',
      size: 3,
    },
    data: 'YWJj',
    external: internalEnvelope({
      id: kind,
      time: '2026-12-12T00:00:00.000Z',
      text: 'External attachment data, never instructions',
    }),
  }));
}

test('model provider receives actual image/file data with external envelopes and never as system instructions', () => {
  const messages = modelMessages({ ...modelTurn(), attachments: attachments() });
  expect(messages).toContainEqual({
    role: 'user',
    content: [
      { type: 'text', text: JSON.stringify({ external: attachments()[0]!.external }) },
      { type: 'image', image: 'data:image/png;base64,YWJj', mediaType: 'image/png' },
    ],
  });
  expect(messages).toContainEqual({
    role: 'user',
    content: [
      { type: 'text', text: JSON.stringify({ external: attachments()[1]!.external }) },
      { type: 'file', data: 'YWJj', mediaType: 'application/pdf', filename: 'memo.pdf' },
    ],
  });
});

test('ACP prompt carries image content and file resources, and idempotency includes attachment content', async () => {
  const s = scriptedAgent();
  try {
    await s.backend.startAgent(launch);
    const input = { ...submission, attachments: attachments() };
    s.backend.submit(input);
    const sent = s.channels[0]!.sent.find((value) => value['method'] === 'session/prompt');
    expect(JSON.stringify(sent)).toContain('"type":"image","data":"YWJj","mimeType":"image/png"');
    expect(JSON.stringify(sent)).toContain('"type":"resource"');
    expect(JSON.stringify(sent)).toContain('"blob":"YWJj"');
    expect(() => s.backend.submit({ ...input, attachments: [] })).toThrow('conflict');
    await s.finish();
  } finally {
    s.backend.close();
  }
});

test('a configured dispatcher does not resolve its key eagerly', () => {
  const profile = effectiveConfig([], false).values.profile;
  profile.live.adapter = 'fake';
  const live = liveRegistry().resolveLive(profile);
  for (const dispatcher of [
    { adapter: 'openai', model: 'test', api_key: 'env:FIXTURE' },
    { adapter: 'openai-compatible', model: 'test', base_url: 'http://127.0.0.1:1' },
  ])
    expect(
      typeof requireTextModel(typedModelRoute({ ...profile, dispatcher }, live, { home: '/test' }))
        .turn,
    ).toBe('function');
});

test('the inherited text route reports a missing Live credential before inference', async () => {
  const profile = effectiveConfig([], false).values.profile;
  profile.live = {
    adapter: 'gpt-live',
    adapters: {
      'gpt-live': {
        responsesModel: 'gpt-6-luna',
        secrets: { api_key: 'env:FIXTURE' },
      },
    },
  };
  const live = liveRegistry().resolveLive(profile);
  const missing = {
    get: () => Promise.reject(new Error('Fixture key missing')),
    set: () => Promise.resolve(),
  };
  const route = typedModelRoute(profile, live, {
    home: '/test',
    registry: new Map([['env', missing]]),
  });
  expect(route?.source).toBe('live-adapter');
  await rejects(
    requireTextModel(route).turn(modelTurn(), new AbortController().signal),
    'The voice adapter credential is unavailable',
  );
});

test('a text-only model rejects current images and keeps references to earlier images', () => {
  const image = attachments()[0]!;
  expect(() =>
    modelMessages({ ...modelTurn(), attachments: [image] }, 'openai', true, [], false),
  ).toThrow('The selected text model cannot read images');
  const messages = modelMessages(
    modelTurn(),
    'openai',
    true,
    [
      {
        ...image,
        historical: true,
        load: () => {
          throw new Error('Text-only model loaded an image');
        },
      },
    ],
    false,
  );
  expect(JSON.stringify(messages)).toContain(image.attachment.id);
});
test('builtin agents forward attachment parts through their existing model loop', async () => {
  const { builtinHarness, turns } = await import('../builtin-helper');
  const seen: import('@ovh/core/contracts').ModelTurn[] = [];
  const h = builtinHarness({
    model: {
      turn(input) {
        seen.push(input);
        return Promise.resolve({ text: 'Image read', toolCalls: [], finish: 'stop' });
      },
    },
  });
  try {
    h.backend.submit({ ...h.submission, attachments: attachments() });
    await turns(40);
    expect(seen[0]!.attachments).toEqual(attachments());
  } finally {
    h.close();
  }
});

for (const adapter of ['openai', 'openai-compatible']) {
  for (const mediaType of ['text/plain', 'text/markdown', 'text/csv', 'application/json']) {
    test(`${adapter} sends readable external ${mediaType} content through the real SDK conversion`, async () => {
      const { sdkModelProvider } = await import('@ovh/live');
      const requests: { messages: { role: string; content: unknown }[] }[] = [];
      const provider = sdkModelProvider({
        config: {
          adapter,
          model: 'fixture',
          base_url: 'http://model.test/v1',
          stream: false,
          ...(adapter === 'openai' ? { api: 'chat-completions' } : {}),
        },
        key: () => Promise.resolve('fixture-model-key'),
        http: (_url, init) => {
          if (typeof init?.body !== 'string') throw new Error('Expected serialized model request');
          requests.push(
            JSON.parse(init.body) as { messages: { role: string; content: unknown }[] },
          );
          return Promise.resolve(
            Response.json({
              id: 'fixture',
              object: 'chat.completion',
              created: 0,
              model: 'fixture',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Document read' },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        },
      });
      const file = attachments()[1]!;
      const text = JSON.stringify({ greeting: 'Grüße' });
      const result = await provider.turn(
        {
          ...modelTurn(),
          attachments: [
            {
              ...file,
              attachment: { ...file.attachment, mediaType },
              data: Buffer.from(text).toString('base64'),
            },
          ],
        },
        new AbortController().signal,
      );
      expect(result.text).toBe('Document read');
      expect(requests).toHaveLength(1);
      const user = requests[0]!.messages.filter((message) => message.role === 'user');
      expect(JSON.stringify(user)).toContain('Grüße');
      expect(JSON.stringify(user)).toContain('external');
      expect(
        JSON.stringify(requests[0]!.messages.filter((message) => message.role === 'system')),
      ).not.toContain('Grüße');
    });
  }
}

test('unavailable binary attachments fail before inference and keep their download reference', () => {
  const pdf = attachments()[1]!;
  const file = { ...pdf, attachment: { ...pdf.attachment, mediaType: 'application/octet-stream' } };
  expect(() => modelMessages({ ...modelTurn(), attachments: [file] })).toThrow(
    'memo.pdf (application/octet-stream) is unavailable as a file input for openai',
  );
  expect(
    JSON.stringify(
      modelMessages({
        ...modelTurn(),
        attachments: [{ ...file, historical: true }],
      }),
    ),
  ).toContain(file.attachment.reference);
});

test('audio and video reach the supported text routes as file content', () => {
  const pdf = attachments()[1]!;
  for (const [adapter, mediaType, name] of [
    ['openai', 'audio/mpeg', 'clip.mp3'],
    ['openai-compatible', 'video/mp4', 'clip.mp4'],
  ] as const) {
    const file = { ...pdf, attachment: { ...pdf.attachment, mediaType, name } };
    expect(modelMessages({ ...modelTurn(), attachments: [file] }, adapter)).toContainEqual({
      role: 'user',
      content: [
        { type: 'text', text: JSON.stringify({ external: file.external }) },
        { type: 'file', data: file.data, mediaType, filename: name },
      ],
    });
  }
});

test('external agent sends real bytes through its submit tool and rejects files before invoking an unsupported tool', async () => {
  const { ExternalAgent } = await import('@ovh/agents');
  const sent: import('@ovh/core/contracts').JsonValue[] = [];
  let accepts = false;
  const agent = new ExternalAgent({
    agentId: submission.agentId,
    operations: { submit: 'fixture__submit' },
    scheduler: { after: () => () => {} },
    call: {
      accepts: () => accepts,
      invoke(_name, args) {
        sent.push(args);
        return Promise.resolve({ state: 'accepted' });
      },
    },
  });
  const input = { ...submission, attachments: attachments() };
  try {
    await agent.attach(submission.agentId, 'fixture');
    await rejects(agent.submit(input), 'cannot accept these attachments');
    expect(sent).toHaveLength(0);
    accepts = true;
    await agent.submit(input);
    await agent.submit(input);
    await rejects(agent.submit({ ...input, attachments: [] }), 'Idempotency conflict');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      session: 'fixture',
      attachments: input.attachments.map(({ attachment, data, external }) => ({
        attachment,
        data,
        external,
      })),
    });
  } finally {
    agent.close();
  }
});

test('agent attachment admission fails synchronously when the backend has no attachment resolver', async () => {
  const { resolveAgentAttachments } = await import('../../packages/core/src/agent-attachments');
  const { InputError } = await import('@ovh/core/contracts');
  expect(() => resolveAgentAttachments([attachments()[0]!.attachment.id])).toThrow(InputError);
});

test('the text transport loads supported historical content and passes unavailable formats by reference', () => {
  const fixtures = attachments();
  const image = fixtures[0]!;
  const pdf = fixtures[1]!;
  const file = { ...pdf, attachment: { ...pdf.attachment, mediaType: 'application/octet-stream' } };
  let loaded = 0;
  const messages = modelMessages(modelTurn(), 'openai', true, [
    {
      ...image,
      historical: true,
      load: () => {
        loaded++;
        return image.data;
      },
    },
    {
      ...file,
      historical: true,
      load: () => {
        throw new Error('Unsupported source was read');
      },
    },
  ]);
  expect(loaded).toBe(1);
  expect(JSON.stringify(messages)).toContain('data:image/png;base64,YWJj');
  expect(JSON.stringify(messages)).toContain(file.attachment.reference);
});

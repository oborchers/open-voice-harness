import { expect, test } from 'bun:test';
import { ApiError } from '../../apps/web/platform/api';
import { canvasApi } from '../../apps/web/platform/api-canvas';
import { decision, decisionId } from './web-canvas-fixtures';

function server(answers: Response[]) {
  const asked: { path: string; body?: unknown }[] = [];
  const fetch = ((path: string, init?: RequestInit) => {
    asked.push({
      path,
      ...(init?.body ? { body: JSON.parse(init.body as string) as unknown } : {}),
    });
    return Promise.resolve(answers.shift()!);
  }) as typeof globalThis.fetch;
  const api = canvasApi(fetch, async <T>(path: string) => (await fetch(path)).json() as Promise<T>);
  return { api, asked };
}
const states = 'state=open&state=clarifying&state=submitted&state=answered&state=failed';

test('every page of the listed decisions is read', async () => {
  const { api, asked } = server([
    Response.json({ decisions: [decision(1)], next: 'a b' }),
    Response.json({ decisions: [decision(2)] }),
    Response.json(decision(3)),
    Response.json({ id: 'art_1' }),
  ]);
  expect((await api.decisions()).map(({ id }) => id)).toEqual([decisionId(1), decisionId(2)]);
  expect((await api.decision(decisionId(3))).id).toBe(decisionId(3));
  await api.referencedArtifact('art_1');
  expect(asked.map(({ path }) => path)).toEqual([
    `/v1/decisions?${states}`,
    `/v1/decisions?${states}&cursor=a%20b`,
    `/v1/decisions/${decisionId(3)}`,
    '/v1/artifacts/art_1',
  ]);
});

const answer = { revision: 1, kind: 'answer' as const, request_id: 'key-1' };

test('an answer is taken, refused with the reason, or not known to have arrived', async () => {
  const newer = decision(1, {}, { revision: 2 });
  const { api, asked } = server([
    Response.json(decision(1)),
    Response.json({ error: 'The question changed', decision: newer }, { status: 409 }),
    Response.json({ error: 'Only the user answers' }, { status: 403 }),
    new Response('no', { status: 400 }),
    new Response('down', { status: 503 }),
  ]);
  const send = () => api.answerDecision(decisionId(1), answer);
  expect(await send()).toMatchObject({ accepted: true, decision: { id: decisionId(1) } });
  expect(await send()).toMatchObject({
    accepted: false,
    reason: 'The question changed',
    decision: { revision: 2 },
  });
  expect(await send()).toEqual({ accepted: false, reason: 'Only the user answers' });
  expect(await send()).toEqual({ accepted: false, reason: 'Request failed with status 400' });
  expect(send()).rejects.toBeInstanceOf(ApiError);
  expect(asked[0]).toEqual({ path: `/v1/decisions/${decisionId(1)}/answer`, body: answer });
});

test('a sheet and a file that a question points to are read by their IDs', async () => {
  const { api, asked } = server([
    Response.json({ id: 'doc_1' }),
    Response.json({ file_id: 'upl_1' }),
    new Response('bytes'),
    new Response('{"error":"File not found"}', { status: 404 }),
  ]);
  await api.document('doc_1');
  await api.basisFile('upl_1');
  expect(await (await api.basisBytes('upl_1')).text()).toBe('bytes');
  expect(await api.basisBytes('upl_2').catch((error: unknown) => error)).toBeInstanceOf(ApiError);
  expect(asked.map(({ path }) => path)).toEqual([
    '/v1/documents/doc_1',
    '/v1/files/upl_1',
    '/v1/files/upl_1/content',
    '/v1/files/upl_2/content',
  ]);
});

test('the canvas list is read page by page, and a command answers with what it changed', async () => {
  const topics = [{ topic: 'Garden' }];
  const { api, asked } = server([
    Response.json({ seq: 7, topics, items: [{ number: 1 }], next: '1' }),
    Response.json({ seq: 7, items: [{ number: 2 }] }),
    Response.json({ seq: 8, items: [] }),
    Response.json({ error: 'There is nothing to take back' }, { status: 400 }),
  ]);
  expect(await api.canvasItems()).toEqual({
    seq: 7,
    topics,
    items: [{ number: 1 }, { number: 2 }],
  } as never);
  expect(await api.canvasCommand({ action: 'undo', by: 'user' })).toEqual({ seq: 8, items: [] });
  expect(api.canvasCommand({ action: 'undo' })).rejects.toBeInstanceOf(ApiError);
  expect(asked.slice(0, 3)).toEqual([
    { path: '/v1/canvas' },
    { path: '/v1/canvas?after=1' },
    { path: '/v1/canvas/commands', body: { action: 'undo', by: 'user' } },
  ]);
});

test('a dropped file goes as its bytes with its name and place, and a refusal is thrown', async () => {
  const asked: { path: string; type: string | undefined }[] = [];
  const answers = [
    Response.json({ seq: 1, items: [] }),
    Response.json({ seq: 2, items: [] }),
    Response.json({ error: 'Too large' }, { status: 413 }),
  ];
  const fetch = ((path: string, init?: RequestInit) => {
    asked.push({ path, type: (init!.headers as Record<string, string>)['Content-Type'] });
    return Promise.resolve(answers.shift()!);
  }) as typeof globalThis.fetch;
  const api = canvasApi(fetch, () => Promise.reject(new Error('unused')));
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  await api.dropFile(file, 'a b.png', { topic: 'Roof', area: 'Private' });
  await api.dropFile(new File(['x'], 'raw'), 'raw', {});
  expect(api.dropFile(file, 'a.png', {})).rejects.toThrow('Too large');
  expect(asked.slice(0, 2)).toEqual([
    { path: '/v1/canvas/files?name=a+b.png&topic=Roof&area=Private', type: 'image/png' },
    { path: '/v1/canvas/files?name=raw', type: 'application/octet-stream' },
  ]);
});

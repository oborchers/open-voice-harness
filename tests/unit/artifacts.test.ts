import { expect, test } from 'bun:test';
import { artifactTool } from '../../packages/agents/src/artifact';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { voiceContext, voiceSnapshot } from '../../packages/server/src/ingress/voice-context';
import { parseId } from '@ovh/core/contracts';
import type { ArtifactInput, JsonValue, SessionId } from '@ovh/core/contracts';
import { harness } from './helpers';

const none = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};
const open = (fields: Partial<ArtifactInput> = {}): ArtifactInput => ({
  action: 'open',
  ...none,
  ...fields,
});

function setup() {
  const { store, ids } = harness();
  const session = store.create('/work').id;
  const tool = (input: ArtifactInput, id: SessionId = session, context?: { taskId: never }) =>
    artifactTool(artifactPorts(store, id), input, context) as {
      status?: string;
      code?: string;
      artifactId?: string;
      text?: string;
      state?: string;
    };
  const task = (state: 'running' | 'completed' | 'failed', output: string) => {
    const id = parseId('task', ids.next('task'));
    store.putRecord({
      id,
      sessionId: session,
      conversationId: store.session(session).conversationId,
      state,
      data: {
        agent: 'worker',
        title: 'Draft',
        output,
        ...(state === 'running' ? {} : { finishedAt: '2026-12-10T12:00:00.000Z' }),
      },
    });
    return id;
  };
  const call = (remoteTask?: Record<string, JsonValue>) => {
    const id = parseId('call', ids.next('call'));
    store.putRecord({
      id,
      sessionId: session,
      state: 'succeeded',
      data: {
        scope: 'live:test',
        providerCallId: id,
        providerGen: 0,
        name: 'mcp_call',
        input: {},
        ...(remoteTask ? { remoteTask } : {}),
      },
    });
    return id;
  };
  return { store, session, tool, task, call };
}

const remote = (state: string, result: JsonValue) => ({
  server: 'sessions',
  endpoint: 'https://example.test/mcp',
  account: 'local',
  tool: 'ask_session',
  state,
  createdAt: '2026-12-10T12:00:00.000Z',
  result,
});

test('a conversation shows one text at a time and keeps the others closed', () => {
  const { store, session, tool } = setup();
  const first = tool(open({ title: '  First  ', text: 'one' })).artifactId!;
  const second = tool(open({ title: 'x'.repeat(200), text: '' })).artifactId!;
  expect(store.artifacts.current(session)?.id).toBe(second as never);
  expect(store.artifacts.get(session, first)).toMatchObject({
    state: 'closed',
    data: { title: 'First', revision: 1 },
  });
  expect(store.artifacts.get(session, second)?.data.title).toHaveLength(160);
  expect(tool(open({ id: first }))).toEqual({
    artifactId: first,
    title: 'First',
    text: 'one',
    state: 'open',
    revision: 1,
    nextOffset: null,
  } as never);
  expect(store.artifacts.get(session, second)?.state).toBe('closed');

  const events = store.watermark();
  tool(open({ id: first }));
  expect(store.watermark()).toBe(events);
  expect(tool({ action: 'close', ...none, id: first }).state).toBe('closed');
  const closed = store.watermark();
  expect(tool({ action: 'close', ...none, id: first }).state).toBe('closed');
  expect(store.watermark()).toBe(closed);
  expect(store.snapshot(session).artifact).toBeUndefined();
});

test('another conversation cannot reach a text, and deleting one removes its texts', () => {
  const { store, session, tool } = setup();
  const id = tool(open({ title: 'Draft', text: 'one' })).artifactId!;
  const other = store.create('/work').id;
  expect(tool(open({ id }), other)).toMatchObject({ status: 'failed', code: 'not_found' });
  expect(tool({ action: 'close', ...none, id }, other).code).toBe('not_found');
  expect(store.artifacts.current(session)?.state).toBe('open');
  expect(store.conversations.unused(session)).toBe(false);
  store.conversations.remove(session);
  expect(store.record(id)).toBeUndefined();
});

test('a long text is read in pages that add up to the whole of it', () => {
  const { tool } = setup();
  const long = 'A tree 🌳 and a path. '.repeat(2000);
  const id = tool(open({ title: 'Long', text: long })).artifactId!;
  let read = '';
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    const page = tool(open({ id, offset })) as { text?: string; nextOffset?: number | null };
    expect(page.text!.length).toBeLessThanOrEqual(16_000);
    read += page.text;
    offset = page.nextOffset!;
    pages++;
  }
  expect(read).toBe(long);
  expect(pages).toBe(3);
});

test('a wrong call changes nothing and says why', () => {
  const { store, session, tool } = setup();
  const failures: [ArtifactInput, string][] = [
    [open({ text: 'one' }), 'invalid_arguments'],
    [open({ title: ' ', text: 'one' }), 'invalid_arguments'],
    [open({ title: 'Draft' }), 'invalid_arguments'],
    [open({ title: 'Draft', text: 'one', result_id: 'task_x' }), 'invalid_arguments'],
    [{ action: 'close', ...none }, 'invalid_arguments'],
    [open({ title: 'Draft', result_id: 'msg_00000000000000000000000000' }), 'result_unavailable'],
  ];
  for (const [input, code] of failures)
    expect(tool(input)).toMatchObject({ status: 'failed', code });
  expect(() => tool(open({ id: 'draft' }))).toThrow('Invalid art ID');
  expect(
    tool(open({ title: 'Draft', text: 'one' }), session, { taskId: 'task_1' as never }).code,
  ).toBe('unavailable_in_task');
  expect(store.artifacts.current(session)).toBeUndefined();
});

test('a finished result is copied whole, and nothing unfinished is', () => {
  const { store, session, tool, task, call } = setup();
  const long = 'Line with "quotes"\n'.repeat(2000);
  const content = [
    { type: 'text', text: long },
    { type: 'text', text: 'End.' },
  ];
  const copy = (resultId: string) => tool(open({ title: 'Draft', result_id: resultId }));
  const text = (resultId: string) =>
    store.artifacts.get(session, copy(resultId).artifactId!)?.data.text;
  expect(text(task('completed', long))).toBe(long);
  expect(text(call(remote('completed', { content })))).toBe(`${long}\n\nEnd.`);
  expect(text(call(remote('completed', { structuredContent: { a: 1 } })))).toBe('{"a":1}');
  for (const unfinished of [
    task('running', 'partial'),
    task('failed', 'broken'),
    task('completed', ' '),
    call(),
    call(remote('working', { content })),
    call(remote('completed', {})),
  ])
    expect(copy(unfinished).code).toBe('result_unavailable');
  const other = store.create('/work').id;
  expect(tool(open({ title: 'Draft', result_id: task('completed', 'x') }), other).code).toBe(
    'result_unavailable',
  );
});

test('a new voice connection gets the shown text, later refreshes only name it', () => {
  const { store, session, tool } = setup();
  expect(voiceSnapshot(store, session)).not.toHaveProperty('artifact');
  const id = tool(open({ title: 'Draft', text: 'The exact wording' })).artifactId!;
  expect(voiceSnapshot(store, session).artifact).toEqual({
    id: id as never,
    title: 'Draft',
    revision: 1,
    changedBy: { kind: 'model' },
  });
  expect(voiceContext(store, session).text).not.toContain('The exact wording');
  expect(voiceContext(store, session, true).text).toContain('The exact wording');
  tool(open({ title: 'Long', text: 'long '.repeat(4000) }));
  const brief = voiceContext(store, session, true).text;
  expect(brief).toContain('"title":"Long"');
  expect(brief).toContain('"textOmitted":true');
  expect(brief).not.toContain('long long');
});

test('texts are listed last written first, and the new one is reported before the old one', () => {
  const { store, session, tool } = setup();
  const first = tool(open({ title: 'First', text: 'one' })).artifactId!;
  const seen: string[] = [];
  const stop = store.subscribe(({ type, data }) => {
    const record = data as { id?: string; state?: string };
    if (type === 'record.changed' && record.id?.startsWith('art_'))
      seen.push(`${record.id === first ? 'first' : 'second'} ${record.state}`);
  });
  const second = tool(open({ title: 'Second', text: 'two' })).artifactId!;
  stop();
  expect(seen).toEqual(['second open', 'first closed']);
  expect(store.artifacts.all(session).map(({ id }) => String(id))).toEqual([second, first]);
});

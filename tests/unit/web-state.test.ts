import { expect, test } from 'bun:test';
import { approvalView } from '../../apps/web/state/approvals';
import {
  fileSize,
  mediaTypeOf,
  pickerTypes,
  unreadByModel,
} from '../../apps/web/state/attachments';
import { callLabel, endNotice, inCall } from '../../apps/web/state/call';
import { conversationFiles } from '../../apps/web/state/conversation-files';
import { fields, list, text } from '../../apps/web/state/json';
import { displayTitle } from '../../apps/web/ui/title';
import { emptySession, sessionReducer } from '../../apps/web/state/session';
import { taskBoard } from '../../apps/web/state/tasks';
import { recordedActivity } from '../../apps/web/state/recorded-activity';
import { threadItems } from '../../apps/web/state/thread';
import type {
  ActiveVoiceTool,
  Request,
  Task,
  TranscriptEntry,
  TranscriptToolEvent,
  TypedMessage,
  TypedMessageId,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { conversationId, entry, permission, record, snapshot, spoken, task } from './web-fakes';

test('unknown JSON never throws', () => {
  expect(fields(null)).toEqual({});
  expect(fields([1])).toEqual({});
  expect(text(3)).toBe('');
  expect(list('no')).toEqual([]);
});

test('file status comes from the owning history and duplicate fields share one source link', () => {
  const id = conversationId(1);
  const attachment = (digit: string) => ({
    kind: 'file' as const,
    reference: `/v1/conversations/${id}/attachments/upl_${digit.repeat(26)}`,
  });
  const denied = { ...attachment('1'), availabilityIssue: 'forbidden' as const };
  const unverified = attachment('2');
  const misleading = { ...unverified, availability: 'available' as const };
  const history: TranscriptEntry[] = [
    { ...entry(1, 1, 'user', 'Two files'), attachments: [denied, unverified, denied] },
    { ...entry(2, 2, 'user', 'Other conversation'), attachments: [misleading] },
    { ...entry(1, 3, 'agent', 'Playback copy'), attachments: [misleading], toolDelivery: true },
  ];
  const items = threadItems(history, {}, id);
  expect(conversationFiles(id, items, history)).toMatchObject([
    {
      reference: denied.reference,
      name: 'Unnamed file',
      availability: 'forbidden',
      occurrences: [{ target: 'transcript-1', number: 1 }],
    },
    {
      reference: unverified.reference,
      availability: undefined,
      occurrences: [{ target: 'transcript-1', number: 1 }],
    },
  ]);
});

test('tool and agent rows keep their position and use the latest outcome after reload', () => {
  const callId = parseId('call', 'call_00000000000000000000000001');
  const taskId = task().id;
  const remote = { callId, source: 'fixture', tool: 'ask_session' };
  const agent = { source: 'worker', tool: 'agent_submit', title: 'Run the tests' };
  const event = (
    sequence: number,
    toolEvent: TranscriptToolEvent,
    fields: Partial<TranscriptEntry> = {},
  ) => ({ ...entry(1, sequence, 'agent', ''), toolEvent, ...fields });
  const history = [
    event(1, { ...remote, kind: 'tool_call', state: 'running', detail: 'question' }),
    event(2, { ...agent, kind: 'agent_call', state: 'running', detail: 'assignment' }, { taskId }),
    event(3, { ...remote, kind: 'tool_result', state: 'waiting_reply', detail: 'receipt' }),
    { ...entry(1, 4, 'agent', 'Task completed'), taskId, kind: 'task_notice' as const },
  ];
  const live = {
    5: event(
      5,
      { ...agent, kind: 'agent_result', state: 'completed' },
      { taskId, text: 'All tests passed.' },
    ),
    6: event(
      6,
      { ...remote, kind: 'task_reply', state: 'completed', detail: 'saved result' },
      { text: 'The answer.' },
    ),
    7: { ...entry(1, 7, 'agent', 'Duplicate result'), toolDelivery: true as const },
  };
  expect(threadItems(history, {}, conversationId(1))).toMatchObject([
    { id: callId, toolEvent: { state: 'waiting_reply' } },
    { id: taskId, toolEvent: { state: 'running' } },
  ]);
  expect(recordedActivity(threadItems(history, {}, conversationId(1)))).toMatchObject([
    { id: taskId, status: 'Last recorded as running', target: `tool-${taskId}`, result: false },
    { id: callId, status: 'Waiting for reply', target: `tool-${callId}`, result: false },
  ]);
  const rows = threadItems(history, live, conversationId(1));
  expect(rows).toMatchObject([
    {
      id: callId,
      toolEvent: { kind: 'tool_result', state: 'completed', detail: 'question\n\nreceipt' },
      text: '',
    },
    {
      id: taskId,
      toolEvent: { state: 'completed', detail: 'assignment' },
      text: 'All tests passed.',
    },
    {
      id: '6',
      replyTo: callId,
      toolEvent: { kind: 'task_reply', state: 'completed', detail: 'saved result' },
      text: 'The answer.',
    },
  ]);
  expect(threadItems([...history, ...Object.values(live)], {}, conversationId(1))).toEqual(
    rows.map((row) => ({ ...row, fresh: false })),
  );
  expect(recordedActivity(rows)).toMatchObject([
    { id: taskId, status: 'Done', target: `tool-${taskId}`, result: true },
    { id: callId, status: 'Done', target: 'result-6', result: true },
  ]);
  expect(recordedActivity(threadItems(history, live, conversationId(2)))).toEqual([]);
});
test('session state follows records and transcript of one conversation', () => {
  let state = sessionReducer(emptySession, { type: 'snapshot', snapshot: snapshot(1, [task()]) });
  expect(state.folder).toBe('/work/inventory');
  expect(state.conversationId).toBe(conversationId(1));
  const apply = (event: Parameters<typeof sessionReducer>[1]) => {
    state = sessionReducer(state, event);
  };
  apply({ type: 'event', event: spoken(entry(1, 1, 'user', 'Hi')) });
  apply({ type: 'event', event: record(permission()) });
  apply({ type: 'event', event: record(task('running')) });
  for (const ignored of [record({ id: 'msg_1' }), record({}), record(null)])
    apply({ type: 'event', event: ignored });
  apply({ type: 'event', event: { ...record({}), type: 'live.transcript' } });
  expect(Object.keys(state.entries)).toEqual(['1']);
  expect(Object.keys(state.requests)).toHaveLength(1);
  expect(state.tasks[task().id]!.state).toBe('running');
  apply({ type: 'snapshot', snapshot: snapshot(1) });
  expect(Object.keys(state.entries)).toEqual(['1']);
  apply({ type: 'snapshot', snapshot: snapshot(2) });
  expect(state.entries).toEqual({});
});
test('speech fragments join into one message until the speaker or the moment changes', () => {
  const at = (sequence: number, role: 'user' | 'assistant', words: string, seconds: number) => ({
    ...entry(1, sequence, role, words),
    time: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString(),
  });
  const items = threadItems(
    [at(1, 'user', 'Why ', 0), at(2, 'user', 'so?', 1), at(3, 'assistant', 'Because', 2)],
    {
      2: at(2, 'user', 'so?', 1),
      4: at(4, 'assistant', ' later', 60),
      5: entry(2, 5, 'user', 'other conversation'),
      6: entry(1, 6, 'agent', 'report'),
    },
    conversationId(1),
  );
  expect(items.map((item) => [item.role, item.text, item.playback])).toEqual([
    ['user', 'Why so?', undefined],
    ['assistant', 'Because', 'unconfirmed'],
    ['assistant', ' later', 'unconfirmed'],
    ['agent', 'report', 'unconfirmed'],
  ]);
  expect(items.at(-1)!.source).toBe('Agent result');
  const note = { ...entry(1, 7, 'agent', 'note'), messageId: 'msg_1' };
  expect(threadItems([note as ReturnType<typeof entry>], {}, conversationId(1))[0]!.source).toBe(
    'Agent message',
  );
});
test('agent entries are labelled by what the runtime says they are', () => {
  const from = (sequence: number, extra: object) => ({
    ...entry(1, sequence, 'agent', '{"requestId":"customer-1"}'),
    ...extra,
  });
  const items = threadItems(
    [
      from(1, { messageId: 'msg_1', kind: 'input_request' }),
      from(2, { messageId: 'msg_2', kind: 'task_notice' }),
      from(3, { messageId: 'msg_3' }),
      from(4, {}),
    ],
    {},
    conversationId(1),
  );
  expect(items.map((item) => item.source)).toEqual([
    'Agent request',
    'Task update',
    'Agent message',
    'Agent result',
  ]);
  expect(items[2]!.text).toBe('{"requestId":"customer-1"}');
});

test('interleaved transcript deltas update their own contribution across history and live updates', () => {
  const first = { ...entry(1, 1, 'user', 'Hi, grü'), inputId: 'opening' };
  const overlap = { ...entry(1, 2, 'assistant', 'Hello'), responseId: 'reply' };
  const items = threadItems(
    [first, overlap],
    {
      2: { ...overlap, hearing: 'interrupted' },
      3: { ...first, sequence: 3, text: 'ß dich.' },
      4: { ...overlap, sequence: 4, text: ' there.' },
      5: { ...first, sequence: 5, inputId: 'next', text: 'A new question.' },
      6: { ...overlap, sequence: 6, responseId: 'next', text: 'A new answer.' },
    },
    conversationId(1),
  );
  expect(
    items.map(({ id, role, text, playback, fresh }) => ({ id, role, text, playback, fresh })),
  ).toEqual([
    { id: '1', role: 'user', text: 'Hi, grüß dich.', playback: undefined, fresh: true },
    { id: '2', role: 'assistant', text: 'Hello there.', playback: 'interrupted', fresh: true },
    { id: '5', role: 'user', text: 'A new question.', playback: undefined, fresh: true },
    { id: '6', role: 'assistant', text: 'A new answer.', playback: 'unconfirmed', fresh: true },
  ]);
});

test('saved transcripts without IDs can join a clipped word across a brief overlap', () => {
  const items = threadItems(
    [
      entry(1, 1, 'user', 'Hi, grü'),
      entry(1, 2, 'assistant', 'Hello.'),
      entry(1, 3, 'user', 'ß dich.'),
      entry(1, 4, 'user', ' A separate turn.'),
    ].map((line, index) => ({
      ...line,
      time: new Date(Date.parse(line.time) + [0, 10, 210, 25000][index]!).toISOString(),
    })),
    {},
    conversationId(1),
  );
  expect(items.map(({ text }) => text)).toEqual(['Hi, grüß dich.', 'Hello.', ' A separate turn.']);
});

test('GPT-Live transcript timing keeps delayed fragments together and separates a later turn', () => {
  const first = entry(1, 1, 'user', 'What is');
  const fragments = [
    { ...first, providerTiming: { startMs: 2000, endMs: 2200 } },
    { ...entry(1, 2, 'assistant', 'Hello.'), providerTiming: { startMs: 2300, endMs: 2400 } },
    {
      ...first,
      sequence: 3,
      text: ' the time?',
      time: '2026-12-12T13:00:05.000Z',
      providerTiming: { startMs: 2200, endMs: 2700 },
    },
    {
      ...first,
      sequence: 4,
      text: 'Another question.',
      providerTiming: { startMs: 7400, endMs: 7550 },
    },
    {
      ...first,
      sequence: 5,
      text: 'earlier material',
      providerTiming: { startMs: 100, endMs: 300 },
    },
  ];
  expect(threadItems(fragments, {}, conversationId(1)).map(({ text }) => text)).toEqual([
    'What is the time?',
    'Hello.',
    'Another question.',
    'earlier material',
  ]);
});
test('audio order is independent of receipt order, tools and the other speaker', () => {
  const timed = (sequence: number, role: 'user' | 'assistant', text: string, startMs: number) => ({
    ...entry(1, sequence, role, text),
    providerTiming: { startMs, endMs: startMs + 200 },
    providerGen: 1,
  });
  const items = threadItems(
    [
      timed(1, 'user', 'meldung', 33200),
      timed(2, 'assistant', 'Mhm.', 33100),
      entry(1, 3, 'agent', 'Tool update'),
      timed(4, 'user', 'Another turn.', 36000),
      timed(5, 'user', ' Rück', 33000),
      { ...timed(6, 'user', 'New session.', 33200), providerGen: 2 },
    ],
    {},
    conversationId(1),
  );
  expect(items.map(({ id, text }) => [id, text])).toEqual([
    ['1', ' Rückmeldung'],
    ['2', 'Mhm.'],
    ['3', 'Tool update'],
    ['4', 'Another turn.'],
    ['6', 'New session.'],
  ]);
});

test('explicit contribution IDs separate speech even when its audio intervals touch', () => {
  const first = {
    ...entry(1, 1, 'assistant', 'er'),
    responseId: 'one',
    providerTiming: { startMs: 200, endMs: 300 },
  };
  const items = threadItems(
    [
      first,
      { ...first, sequence: 2, responseId: 'two', text: 'Separate.' },
      { ...first, sequence: 3, text: 'Und', providerTiming: { startMs: 100, endMs: 200 } },
      { ...first, sequence: 4, text: 'New session.', providerGen: 2 },
    ],
    {},
    conversationId(1),
  );
  expect(items.map(({ text }) => text)).toEqual(['Under', 'Separate.', 'New session.']);
});
test('mode and cancellation questions keep their own wording', () => {
  const base = permission() as unknown as Request;
  const input = permission().data.input;
  for (const patch of [{ source: 'approval_mode' }, { correlationId: 'cancel:task' }]) {
    const view = approvalView({ ...base, data: { input: { ...input, ...patch } } })!;
    expect(view.choices.map((choice) => choice.label)).toEqual(['Allow', 'Deny']);
    expect([view.detail, view.grant]).toEqual(['', undefined]);
  }
});
test('only transcript entries after the history are fresh', () => {
  const items = threadItems(
    [entry(1, 1, 'user', 'old')],
    { 1: entry(1, 1, 'user', 'old'), 2: entry(1, 2, 'assistant', 'new') },
    conversationId(1),
  );
  expect(items.map((item) => item.fresh)).toEqual([false, true]);
});
test('approval choices respect what the request allows', () => {
  const base = permission() as unknown as Request;
  expect(approvalView(base)!.choices.map((choice) => choice.label)).toEqual([
    'Allow once',
    'This task',
    'This session',
    'Deny',
  ]);
  const input = permission().data.input;
  const make = (patch: object, extra: object = {}) =>
    approvalView({ ...base, ...extra, data: { input: { ...input, ...patch } } });
  expect(make({ approval: undefined })!.choices.map((c) => c.label)).toEqual([
    'Allow once',
    'Deny',
  ]);
  expect(make({ taskId: undefined })!.choices.map((c) => c.label)).toEqual([
    'Allow once',
    'This session',
    'Deny',
  ]);
  expect(make({ options: [] })!.choices).toEqual([]);
  const question = make(
    { question: 'Which?', details: { text: 'Two files' }, approval: null },
    { kind: 'input' },
  )!;
  expect([question.question, question.detail, question.choices[0]!.label]).toEqual([
    'Which?',
    '{"text":"Two files"}',
    'Allow',
  ]);
  expect(make({ question: '' })!.question).toBe('Input needed');
  expect(approvalView({ ...base, state: 'resolved' })).toBeUndefined();
});
test('an approval shows the exact action and what a wider grant would also allow', () => {
  const base = permission() as unknown as Request;
  const input = permission().data.input;
  const make = (patch: object) =>
    approvalView({ ...base, data: { input: { ...input, ...patch } } })!;
  const push = make({ details: { rawInput: { command: 'git push --force', cwd: '/work' } } });
  expect([push.detail, push.grant]).toEqual(['git push --force\nin /work', 'bun test']);
  expect(make({ details: { rawInput: { command: 'ls' } } }).detail).toBe('ls');
  expect(
    make({ workingFolder: '/work/website', details: { rawInput: { command: 'bun test' } } }).detail,
  ).toBe('Working folder: /work/website\nbun test');
  expect(make({ details: { rawInput: { url: 'x' } } }).detail).toContain('"url": "x"');
  const shown = { details: { rawInput: { command: 'rm file' } }, approval: undefined };
  expect([make(shown).detail, make(shown).grant]).toEqual(['rm file', undefined]);
  expect(make({ details: {} }).detail).toBe('');
  expect(make({ details: { messageId: 'msg_1' } }).detail).toBe('');
});
test('the task board puts waiting work first and never claims stale work is running', () => {
  const requests = { r: permission() as unknown as Request };
  const waiting = task();
  const ended = {
    ...task('completed'),
    id: 'task_00000000000000000000000002',
    data: {
      title: 'Archived task',
      agent: 'Claude',
      finishedAt: '2026-12-10T12:00:00.000Z',
      activity: {
        freshness: 'historical',
        subagents: [{ id: 'x', title: 'Child', status: 'running' }],
      },
    },
  } as unknown as Task;
  const board = taskBoard({ [ended.id]: ended, [waiting.id]: waiting }, requests);
  expect(board.tasks.map((view) => view.status)).toEqual(['Needs you', 'Done']);
  expect(board.summary).toBe('Claude is waiting for approval');
  expect(board.waiting).toBe(1);
  expect(board.tasks[0]!.tools.map((step) => step.status)).toEqual(['In progress', 'Unknown']);
  expect(board.tasks[1]!.title).toBe('Archived task');
  expect(board.tasks[1]!.subagents[0]!.status).toBe('Last seen running');
  const running = task('running');
  expect(taskBoard({ a: running }, {}).summary).toBe('Claude is working: Fix the import test');
  const second = { ...running, id: ended.id };
  expect(taskBoard({ a: running, b: second }, {}).summary).toBe('2 tasks are running');
  expect(taskBoard({}, {}).summary).toBe('');
  const tool = { id: 'call_1', name: 'read', startedAt: '2026-01-01T00:00:00.000Z' };
  const busy = taskBoard({}, {}, { call_1: tool as unknown as ActiveVoiceTool });
  expect(busy).toMatchObject({ summary: '', voiceTools: [{ label: 'Read file' }] });
  const loose = taskBoard({}, { r: { ...permission(), kind: 'input' } as unknown as Request });
  expect(loose.loose).toHaveLength(1);
  expect(loose.summary).toBe('An agent is waiting for an answer');
});
test('a task shows the text added while it ran and what became of it', () => {
  const view = task('running');
  const time = '2026-01-01T00:00:00.000Z';
  view.data.followUps = (['sending', 'accepted', 'rejected', 'unknown'] as const).map(
    (outcome) => ({
      time,
      outcome,
      text: `Text ${outcome}`,
    }),
  );
  const shown = taskBoard({ a: view }, {}).tasks[0]!.followUps;
  expect(shown.map(({ label }) => label)).toEqual(['Sending', 'Sent', 'Not accepted', 'Unknown']);
  expect(shown[0]).toMatchObject({ text: 'Text sending', time, tone: 'running' });
});
test('a task shows the model and effort that its agent reported', () => {
  const card = (ran?: object) => {
    const task = {
      id: 'task_1',
      state: 'completed',
      data: { agent: 'pi', title: 'Review', ...(ran ? { ran } : {}) },
    } as unknown as Task;
    return taskBoard({ [task.id]: task }, {}).tasks[0]!.ran;
  };
  expect(card({ model: 'openai/gpt-6.2-sol', modelName: 'GPT-6.2 Sol', effort: 'medium' })).toBe(
    'GPT-6.2 Sol · medium effort',
  );
  expect(card({ model: 'not reported', effort: 'not reported' })).toBe(
    'Model not reported · effort not reported',
  );
  expect(card()).toBeUndefined();
});
test('file types fall back to the extension and sizes read in plain units', () => {
  expect(mediaTypeOf('notes.MD', '')).toBe('text/markdown');
  expect(mediaTypeOf('a.bin', 'audio/x')).toBe('audio/x');
  expect(mediaTypeOf('memo.M4A', 'audio/x-m4a')).toBe('audio/mp4');
  expect(mediaTypeOf('memo', 'audio/x-m4a')).toBe('audio/mp4');
  expect(pickerTypes({ mediaTypes: ['audio/mp4'] })).toBe('audio/mp4,audio/x-m4a');
  expect(pickerTypes({ mediaTypes: ['audio/wav'] })).toBe('audio/wav');
  expect(mediaTypeOf('a', '')).toBe('application/octet-stream');
  expect(mediaTypeOf('shot.HEIC', '')).toBe('image/heic');
  expect(mediaTypeOf('a.zip', 'application/x-zip-compressed')).toBe('application/zip');
  expect(mediaTypeOf('a.x', 'Text/Plain;charset=utf-8')).toBe('text/plain');
  expect(mediaTypeOf('a.x', 'nonsense')).toBe('application/octet-stream');
  expect(pickerTypes({})).toBe('');
  expect(unreadByModel('application/zip', ['image/png'])).toBe(true);
  expect(unreadByModel('text/yaml', ['image/png'])).toBe(false);
  expect(unreadByModel('application/zip', undefined)).toBe(false);
  expect([fileSize(3), fileSize(2048), fileSize(1024 * 1024 * 20), fileSize(1572864)]).toEqual([
    '3 B',
    '2 KB',
    '20 MB',
    '1.5 MB',
  ]);
});
test('call labels and end notices', () => {
  expect(inCall('idle')).toBe(false);
  expect(inCall('standby')).toBe(true);
  expect(callLabel({ phase: 'active', status: 'ready' })).toBe('Listening');
  expect(endNotice({ phase: 'idle', status: 'client_outdated' })).toContain('Reload');
  expect(endNotice({ phase: 'idle', status: 'ended' })).toBeUndefined();
  expect(endNotice({ phase: 'idle', status: 'call_ended' })).toBeUndefined();
  expect(endNotice({ phase: 'active', status: 'error' })).toBeUndefined();
});
test('an empty conversation is not listed under the name of the action that creates one', () => {
  expect(displayTitle('New conversation')).toBe('Untitled');
  expect(displayTitle('Release notes')).toBe('Release notes');
});

test('typed preview updates in place and the final transcript replaces it once', () => {
  const id = 'txt_test' as TypedMessageId;
  const input = {
    ...entry(1, 1, 'user', 'Question'),
    origin: 'typed' as const,
    typedMessageId: id,
  };
  const draft: TypedMessage = {
    id,
    conversationId: input.conversationId,
    input: { text: input.text },
    state: 'running',
    response: 'Par',
  };
  const items = (message: TypedMessage, live = {}) =>
    threadItems([input], live, input.conversationId, { [id]: message });
  expect(items(draft).at(-1)).toMatchObject({ id, role: 'assistant', text: 'Par' });
  expect(items({ ...draft, response: 'Partial' }).at(-1)).toMatchObject({ id, text: 'Partial' });
  expect(items({ ...draft, state: 'interrupted' }).at(-1)).toMatchObject({ text: 'Par' });
  const complete = {
    ...entry(1, 2, 'assistant', 'Final'),
    origin: 'typed' as const,
    typedMessageId: id,
  };
  expect(items(draft, { 2: complete }).map(({ text }) => text)).toEqual(['Question', 'Final']);
  expect(items(draft, { 2: complete }).at(-1)?.id).toBe(id);
});

test('typed reply deltas append and correct the draft loaded at an event watermark', () => {
  const id = 'txt_test' as TypedMessageId;
  const draft: TypedMessage = {
    id,
    conversationId: conversationId(1),
    input: { text: 'Question' },
    state: 'running',
    response: 'A🚀',
  };
  let state = sessionReducer(emptySession, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), typed: [draft] },
  });
  const delta = (position: number, text: string) => {
    state = sessionReducer(state, {
      type: 'event',
      event: { ...record({ id, position, text }), type: 'conversation.message_delta' },
    });
  };
  delta(3, ' partial');
  expect(state.typed[id]?.response).toBe('A🚀 partial');
  delta(3, ' complete');
  expect(state.typed[id]?.response).toBe('A🚀 complete');
  delta(100, 'from a missing prefix');
  expect(state.typed[id]?.response).toBe('A🚀 complete');
  state = sessionReducer(state, { type: 'snapshot', snapshot: snapshot(2) });
  expect(state.typed).toEqual({});
});

test('a snapshot asks for a history reload only when the transcript version moved', () => {
  const first = sessionReducer(emptySession, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), historyVersion: 4 },
  });
  const reloads = first.historyReloads;
  const same = sessionReducer(first, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), historyVersion: 4 },
  });
  expect(same.historyReloads).toBe(reloads);
  const moved = sessionReducer(first, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), historyVersion: 6 },
  });
  expect(moved.historyReloads).toBe(reloads + 1);
  // A transcript event seen on the stream is confirmed, so the matching snapshot needs no reload.
  const seen = sessionReducer(first, {
    type: 'event',
    event: { ...spoken(entry(1, 7, 'user', 'hello')), seq: 8 },
  });
  const after = sessionReducer(seen, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), historyVersion: 8 },
  });
  expect(after.historyReloads).toBe(seen.historyReloads);
  const other = sessionReducer(first, { type: 'snapshot', snapshot: snapshot(2) });
  expect(other.historyReloads).toBe(reloads + 1);
  expect(sessionReducer(moved, { type: 'selection' }).historyReloads).toBe(moved.historyReloads);
});

test('a recovered snapshot and a message that ended unseen both ask for a history reload', () => {
  const first = sessionReducer(emptySession, { type: 'snapshot', snapshot: snapshot(1) });
  const recovered = sessionReducer(first, {
    type: 'snapshot',
    snapshot: snapshot(1),
    recovered: true,
  });
  expect(recovered.historyReloads).toBe(first.historyReloads + 1);
  const typed = {
    id: 'msg_1',
    state: 'running',
  } as unknown as TypedMessage;
  const running = sessionReducer(first, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), typed: [typed] },
  });
  expect(running.historyReloads).toBe(first.historyReloads);
  const ended = sessionReducer(running, {
    type: 'snapshot',
    snapshot: { ...snapshot(1), typed: [] },
  });
  expect(ended.historyReloads).toBe(running.historyReloads + 1);
});

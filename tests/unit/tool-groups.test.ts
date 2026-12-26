import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { TranscriptToolEvent } from '@ovh/core/contracts';
import { groupStatus, groupToolCalls, toolDescription } from '../../apps/web/state/tool-groups';
import { threadItems } from '../../apps/web/state/thread';
import { conversationId, entry, task } from './web-fakes';

function start(sequence: number, providerGen?: number, toolRoundId?: string) {
  return {
    ...entry(1, sequence, 'agent', ''),
    ...(providerGen === undefined ? {} : { providerGen }),
    toolEvent: {
      kind: 'tool_call',
      state: 'running',
      tool: 'read',
      callId: parseId('call', `call_${String(sequence).padStart(26, '0')}`),
      ...(toolRoundId ? { toolRoundId } : {}),
    } satisfies TranscriptToolEvent,
  };
}

// The four calls seen in GPT-Live, with synthetic response and call IDs and no private results.
const gptLiveCalls = ['skill_load', 'mcp_discover', 'mcp_call', 'sessions'].flatMap((tool, i) => {
  const sequence = i * 2 + 1;
  const call = start(sequence, 1, JSON.stringify([1, 'gpt-live', `resp_fixture_${i}`]));
  const toolEvent = {
    ...call.toolEvent,
    tool,
    ...(tool === 'sessions' ? { displayName: 'Sessions' } : {}),
  };
  return [
    { ...call, toolEvent: { ...toolEvent, detail: i === 0 ? '{"name":"ovh"}' : '{}' } },
    {
      ...entry(1, sequence + 1, 'agent', ''),
      toolEvent: { ...toolEvent, kind: 'tool_result', state: 'completed' } as const,
    },
  ];
});

test('a loaded skill keeps its own row outside the group, live and in history', () => {
  const live = Object.fromEntries(gptLiveCalls.map((item) => [item.sequence, item]));
  const running = groupToolCalls(threadItems([], live, conversationId(1)));
  const restored = groupToolCalls(threadItems(gptLiveCalls, {}, conversationId(1)));
  for (const rows of [running, restored]) {
    expect(rows).toHaveLength(2);
    const [skill, group] = rows;
    expect(skill!.calls).toHaveLength(1);
    expect(toolDescription(skill!.toolEvent!, skill!.toolStart!.detail)).toBe('Loaded skill ovh');
    expect(
      group!.calls?.map((call) => toolDescription(call.toolEvent!, call.toolStart!.detail)),
    ).toEqual(['Searched tools', 'Called mcp_call', 'Sessions']);
  }
});

test('a read of a listed SKILL.md is a skill row, and each state has its words', () => {
  const skill = { name: 'receipt-capture', summary: 'Files a receipt.' };
  const read = start(3, 1);
  const rows = groupToolCalls(
    threadItems(
      [start(1, 1), { ...read, toolEvent: { ...read.toolEvent, skill } }, start(5, 1)],
      {},
      conversationId(1),
    ),
  );
  expect(rows.map((row) => row.calls?.length)).toEqual([1, 1, 1]);
  const states = ['running', 'completed', 'failed', 'denied', 'unknown'] as const;
  expect(states.map((state) => toolDescription({ ...read.toolEvent, skill, state }, '{}'))).toEqual(
    [
      'Loading skill receipt-capture',
      'Loaded skill receipt-capture',
      'Couldn’t load skill receipt-capture',
      'Load skill receipt-capture',
      'Load skill receipt-capture',
    ],
  );
});

test('speech, a new provider session and non-tool rows break groups', () => {
  const starts = [
    start(1, 1, 'a'),
    start(2, 1, 'b'),
    entry(1, 3, 'user', 'What about the second file?'),
    start(4, 1, 'b'),
    start(5),
    start(6, 2, 'b'),
    start(7, 2),
    entry(1, 8, 'agent', 'A task update'),
    start(9),
    start(10),
  ];
  const rows = groupToolCalls(threadItems(starts, {}, conversationId(1)));
  expect(rows.map((row) => row.calls?.length ?? row.text)).toEqual([
    2,
    'What about the second file?',
    2,
    2,
    'A task update',
    2,
  ]);
});

test('a live agent submission keeps its call position and shows its reply once at delivery', () => {
  const first = start(1, 1, 'a');
  const { callId } = first.toolEvent;
  first.toolEvent.tool = 'agent_submit';
  const taskId = task().id;
  const agent = { tool: 'agent_submit', source: 'worker' };
  const rows = groupToolCalls(
    threadItems(
      [
        first,
        start(2, 1, 'a'),
        {
          ...entry(1, 3, 'agent', ''),
          taskId,
          toolEvent: { ...agent, callId, kind: 'agent_call', state: 'running' },
        },
        {
          ...entry(1, 4, 'agent', ''),
          toolEvent: { ...agent, callId, kind: 'tool_result', state: 'completed' },
        },
        entry(1, 5, 'assistant', 'The agent is working.'),
        {
          ...entry(1, 6, 'agent', 'The agent finished.'),
          taskId,
          toolEvent: { ...agent, kind: 'agent_result', state: 'completed' },
        },
      ],
      {},
      conversationId(1),
    ),
  );
  expect(rows).toMatchObject([
    { id: callId, calls: [{ id: callId, replyReceived: true, text: '' }, { text: '' }] },
    { text: 'The agent is working.' },
    { replyTo: callId, text: 'The agent finished.' },
  ]);
  expect(groupStatus(rows[0]!.calls!)).toBe('1 running · reply received');
});

test('tool descriptions use a checked argument, a metadata title, or the tool name', () => {
  const event = { kind: 'tool_result', state: 'completed', tool: 'ask_session' } as const;
  expect(toolDescription(event, '{"name":"fixture-worker"}')).toBe('Called ask_session');
  expect(toolDescription({ ...event, displayName: 'Ask a session' }, '{}')).toBe('Ask a session');
  expect(
    toolDescription(
      { ...event, tool: 'skill_load' },
      JSON.stringify({ name: 'skill_load', arguments: JSON.stringify({ name: 'email' }) }),
    ),
  ).toBe('Loaded skill email');
  expect(toolDescription({ ...event, tool: 'lookup', displayName: 'Find a note' }, '')).toBe(
    'Find a note',
  );
  expect(toolDescription({ ...event, tool: 'lookup' }, '')).toBe('Called lookup');
  expect(toolDescription({ ...event, tool: 'skill_load', state: 'failed' }, '{}')).toBe(
    'Couldn’t load a skill',
  );
  expect(toolDescription({ ...event, tool: 'agent_steer' }, '{}')).toBe(
    'Sent instructions to an agent',
  );
});

test('descriptions use one form per state and constrain foreign names and titles', () => {
  const event = { kind: 'tool_result', tool: 'mcp_discover' } as const;
  expect(toolDescription({ ...event, state: 'input_required' }, '')).toBe('Search tools');
  expect(toolDescription({ ...event, state: 'running' }, '')).toBe('Searching tools');
  expect(toolDescription({ ...event, state: 'waiting_reply' }, '')).toBe('Searched tools');
  expect(toolDescription({ ...event, state: 'failed' }, '')).toBe('Searching tools');
  expect(
    toolDescription({ ...event, tool: 'agent_submit', state: 'completed', source: 'worker' }, ''),
  ).toBe('Assigned a task to worker');
  expect(toolDescription({ ...event, tool: 'bad\nname', state: 'failed' }, '')).toBe(
    'Calling a tool',
  );
  expect(
    toolDescription(
      {
        ...event,
        tool: 'lookup',
        state: 'completed',
        displayName: `  Note\u0000s\u202e ${'x'.repeat(100)}  `,
      },
      '',
    ),
  ).toBe(`Notes ${'x'.repeat(73)}…`);
});

test('late replies split a group even within a round and update their original calls', () => {
  const first = start(1, 1, 'a');
  const row = (sequence: number, state: TranscriptToolEvent['state']) => {
    const call = start(sequence - 1, 1, 'a');
    return [
      call,
      {
        ...entry(1, sequence, 'agent', ''),
        toolEvent: { ...call.toolEvent, kind: 'tool_result' as const, state },
      },
    ];
  };
  const reply = (sequence: number, callId: typeof first.toolEvent.callId) => ({
    ...entry(1, sequence, 'agent', 'A reply'),
    toolEvent: {
      ...first.toolEvent,
      callId,
      kind: 'task_reply' as const,
      state: 'completed' as const,
    },
  });
  const second = start(3, 1, 'a');
  const rows = groupToolCalls(
    threadItems(
      [
        first,
        reply(2, first.toolEvent.callId),
        second,
        reply(4, second.toolEvent.callId),
        ...row(6, 'failed'),
        ...row(8, 'failed'),
        ...row(10, 'cancelled'),
        ...row(12, 'unknown'),
      ],
      {},
      conversationId(1),
    ),
  );
  expect(rows.map((item) => item.calls?.length ?? item.text)).toEqual([
    1,
    'A reply',
    1,
    'A reply',
    4,
  ]);
  expect(rows[1]?.replyTo).toBe(first.toolEvent.callId);
  expect(rows[3]?.replyTo).toBe(second.toolEvent.callId);
  expect(groupStatus(rows[0]!.calls!)).toBe('reply received');
  expect(groupStatus(rows[2]!.calls!)).toBe('reply received');
  expect(groupStatus(rows[4]!.calls!)).toBe('2 failed · 1 cancelled · 1 unknown');
});

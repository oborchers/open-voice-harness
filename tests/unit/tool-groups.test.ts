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

test('speech, a different round, and a new connection break groups', () => {
  const starts = [
    start(1, 1, 'a'),
    start(2, 1, 'a'),
    entry(1, 3, 'user', 'What about the second file?'),
    start(4, 1, 'a'),
    start(5, 1, 'b'),
    start(6, 2, 'b'),
    start(7),
    start(8),
    start(9, 2),
    start(10, 2),
  ];
  const rows = groupToolCalls(threadItems(starts, {}, conversationId(1)));
  expect(rows.map((row) => row.calls?.length ?? row.text)).toEqual([
    2,
    'What about the second file?',
    1,
    1,
    1,
    1,
    1,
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
  expect(toolDescription(event, '{"name":"fixture-worker"}')).toBe(
    'Asked fixture-worker for a reply',
  );
  expect(toolDescription(event, '{"name":"line\\nbreak"}')).toBe('Asked a session for a reply');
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
    'Loading a skill',
  );
  expect(toolDescription({ ...event, tool: 'agent_steer' }, '{}')).toBe(
    'Sent instructions to an agent',
  );
});

test('descriptions use one form per state and constrain foreign names and titles', () => {
  const event = { kind: 'tool_result', tool: 'mcp_list' } as const;
  expect(toolDescription({ ...event, state: 'input_required' }, '')).toBe('List MCP servers');
  expect(toolDescription({ ...event, state: 'running' }, '')).toBe('Listing MCP servers');
  expect(toolDescription({ ...event, state: 'waiting_reply' }, '')).toBe('Listed MCP servers');
  expect(toolDescription({ ...event, state: 'failed' }, '')).toBe('Listing MCP servers');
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

test('a known round spans a late reply, and its status counts each non-success state', () => {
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
  expect(rows[0]?.calls).toHaveLength(6);
  expect(groupStatus(rows[0]!.calls!)).toBe(
    '2 failed · 1 cancelled · 1 unknown · 2 replies received',
  );
  expect(rows.slice(1).map(({ text }) => text)).toEqual(['A reply', 'A reply']);
});

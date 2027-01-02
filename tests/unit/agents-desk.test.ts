/** What `status` and `answer` pass on to the decisions of a folder, and what they leave alone. */
import { expect, test } from 'bun:test';
import type { TaskId } from '@ovh/core/contracts';
import { deskAnswer, deskStatus, withPreview, type DeskPort } from '../../packages/agents/src/desk';

function port(on = true) {
  const calls: unknown[] = [];
  const note = (...call: unknown[]) => {
    calls.push(call);
    return Promise.resolve({});
  };
  const desk: DeskPort = {
    enabled: () => on,
    brief: () => ({}),
    list: (name, offset) => note('list', name, offset),
    read: (id, offset) => note('read', id, offset),
    answer: (input) => note('answer', input),
  };
  return { desk, calls };
}
const id = () => 'request';

test('the list and one decision are read, everything else is left to the other tools', async () => {
  const { desk, calls } = port();
  await deskStatus(desk, { view: 'decisions', topic: 'Private' });
  await deskStatus(desk, { id: '6' });
  await deskStatus(desk, { id: 'doc_1', offset: 10 });
  expect(calls).toEqual([
    ['list', 'Private', undefined],
    ['read', '6', 0],
    ['read', 'doc_1', 10],
  ]);
  for (const input of [{}, { id: 'task_1' }, { id: 'res_1' }, { view: 'unread' as const }])
    expect(deskStatus(desk, input)).toBeUndefined();
  expect(deskAnswer(desk, { id: 'req_1' }, id)).toBeUndefined();
});

test('an answer carries the choice, the fields and the words', async () => {
  const { desk, calls } = port();
  await deskAnswer(desk, { id: 'dec_1', option_id: 'a', text: 'yes' }, id);
  await deskAnswer(desk, { id: '2', option_ids: ['a', 'b'], content_json: '{"n":3,"s":"x"}' }, id);
  await deskAnswer(desk, { id: '3', kind: 'later', until: '2030-01-01T00:00:00Z' }, id);
  expect(calls).toEqual([
    ['answer', { id: 'dec_1', request_id: 'request', option_ids: ['a'], text: 'yes' }],
    [
      'answer',
      { id: '2', request_id: 'request', option_ids: ['a', 'b'], values: { n: '3', s: 'x' } },
    ],
    ['answer', { id: '3', request_id: 'request', kind: 'later', until: '2030-01-01T00:00:00Z' }],
  ]);
  for (const content_json of ['nope', '[1]', '"x"'])
    expect(() => deskAnswer(desk, { id: '1', content_json }, id)).toThrow('content_json');
});

test('a task of an agent reaches no decision, and with the preview off nothing does', () => {
  const { desk, calls } = port();
  const task = { taskId: 'task_1' as TaskId };
  expect(() => deskStatus(desk, { view: 'decisions' }, task)).toThrow('user conversation');
  expect(() => deskAnswer(desk, { id: '1' }, id, task)).toThrow('user conversation');
  const off = port(false).desk;
  for (const absent of [off, undefined]) {
    expect(deskStatus(absent, { view: 'decisions' })).toBeUndefined();
    expect(deskAnswer(absent, { id: '1' }, id)).toBeUndefined();
  }
  expect(calls).toEqual([]);
});

test('the declaration follows the switch', () => {
  let on = false;
  const parameters = { type: 'object', properties: {} };
  const shown = withPreview(
    { name: 'status', description: 'Before.', parameters },
    { description: 'With.', parameters: { ...parameters, title: 'preview' } },
    () => on,
  );
  expect([shown.description, shown.parameters]).toEqual(['Before.', parameters]);
  on = true;
  expect([shown.description, (shown.parameters as { title: string }).title]).toEqual([
    'With.',
    'preview',
  ]);
});

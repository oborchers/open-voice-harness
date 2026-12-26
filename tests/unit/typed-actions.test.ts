import { expect, test } from 'bun:test';
import { agentDefinitions, typedDefinitions } from '@ovh/agents';
import { typedActions } from '../../packages/server/src/bootstrap/conversation/typed-actions';

const { offer, allows } = typedActions({});

test('a typed message is offered texts of its own for every tool that asks for a confirmation', () => {
  const offered = offer(agentDefinitions);
  expect(offered.map(({ name }) => name)).toEqual(agentDefinitions.map(({ name }) => name));
  const names = new Set(agentDefinitions.map(({ name }) => name));
  expect(Object.keys(typedDefinitions).filter((name) => !names.has(name))).toEqual([]);
  for (const name of ['agent_cancel', 'approval_mode', 'answer']) {
    const tool = offered.find((entry) => entry.name === name)!;
    expect(tool.description).not.toContain('aloud');
    expect(tool.description).toContain('Typed text');
  }
});

test('a typed answer offers the fields of a task follow-up and runs nothing else', () => {
  const answer = offer(agentDefinitions).find(({ name }) => name === 'answer')!;
  expect(Object.keys((answer.parameters as { properties: object }).properties)).toEqual([
    'id',
    'text',
  ]);
  expect(allows('answer')).toBe(true);
  expect(allows('answer', { id: 'task_1', text: 'Also check the tests.' })).toBe(true);
  expect(allows('answer', { id: 'req_1', option_id: 'cancel' })).toBe(false);
  expect(allows('answer', { id: 'msg_1', text: 'Yes' })).toBe(false);
  expect(allows('agent_cancel', { task_id: 'task_1' })).toBe(true);
});

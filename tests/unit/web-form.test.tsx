import { unregisterDom, registerDom } from './web-dom';
import { afterAll, expect, test } from 'bun:test';
import type { UserRequestAnswer } from '@ovh/core/contracts';
import forms from '../fixtures/elicitation-forms.json';
import { permission } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const library: string = '../../apps/web/node_modules/react-dom/client';
const { createRoot } = (await import(library)) as typeof import('react-dom/client');
const { ApprovalCard } = await import('../../apps/web/ui/approval-card');
const { approvalView } = await import('../../apps/web/state/approvals');
const { formContent } = await import('../../apps/web/state/forms');

const step = (work: () => void) =>
  act(async () => {
    work();
    await Promise.resolve();
  });
const inputs = () => [...document.querySelectorAll('input')];
const button = () => document.querySelector<HTMLButtonElement>('button[type=submit]')!;
async function write(field: HTMLTextAreaElement, value: string) {
  await step(() => {
    Reflect.set(Object.getPrototypeOf(field) as object, 'value', value, field);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('a question with a selection shows its titles and sends what is picked and written', async () => {
  const data = {
    input: {
      question: 'Please answer the following questions.',
      options: [],
      details: { requestedSchema: forms.claudeTwo },
    },
  };
  const view = approvalView({ ...permission(), kind: 'input', data } as never)!;
  expect(view.detail).toBe('');
  const sent: UserRequestAnswer[] = [];
  let fail = true;
  const answer = (value: UserRequestAnswer) => {
    sent.push(value);
    return fail ? Promise.reject(new Error('gone')) : Promise.resolve();
  };
  document.body.innerHTML = '<div id="root"></div>';
  const mount = async () => {
    const root = createRoot(document.getElementById('root')!);
    await step(() => root.render(<ApprovalCard approval={view} answer={answer} />));
    return root;
  };
  let root = await mount();
  expect(inputs().map((input) => input.type)).toEqual(['radio', 'radio', 'checkbox', 'checkbox']);
  expect(document.body.textContent).toContain('Postgres option');
  expect(button().disabled).toBe(true);

  await step(() => inputs()[0]!.click());
  await step(() => inputs()[1]!.click());
  await step(() => inputs()[2]!.click());
  await step(() => inputs()[3]!.click());
  await step(() => inputs()[2]!.click());
  await write(document.querySelectorAll('textarea')[1]!, 'Docs too');
  // An optional single choice can be taken back.
  const clear = [...document.querySelectorAll('button')].find(
    (node) => node.textContent === 'Clear choice',
  )!;
  await step(() => clear.click());
  expect(clear.disabled).toBe(true);
  await step(() => inputs()[1]!.click());

  // Closing the task list keeps what is filled in.
  await step(() => root.unmount());
  root = await mount();
  expect(inputs().map((input) => input.checked)).toEqual([false, true, false, true]);

  await step(() => button().click());
  expect(document.body.textContent).toContain('The answer was not accepted');
  fail = false;
  await step(() => button().click());
  expect(sent.at(-1)).toEqual({
    requestId: view.id as UserRequestAnswer['requestId'],
    outcome: 'answered',
    content: { question_0: 'Postgres', question_1: ['Unit tests'], question_1_custom: 'Docs too' },
  });
  await step(() => root.unmount());
});

test('a count limit is one short line', async () => {
  const items = { type: 'string', enum: ['a', 'b', 'c'] };
  const lines = async (limits: object) => {
    const details = {
      requestedSchema: { properties: { pick: { type: 'array', items, ...limits } } },
    };
    const data = { input: { question: 'Which?', options: [], details } };
    const view = approvalView({ ...permission(), kind: 'input', data } as never)!;
    document.body.innerHTML = '<div id="root"></div>';
    const root = createRoot(document.getElementById('root')!);
    await step(() =>
      root.render(<ApprovalCard approval={view} answer={() => Promise.resolve()} />),
    );
    const found = [...document.querySelectorAll('fieldset p')].map((line) => line.textContent);
    await step(() => root.unmount());
    return found;
  };
  expect(await lines({})).toEqual([]);
  expect(await lines({ maxItems: 2 })).toEqual(['Choose up to 2']);
  expect(await lines({ minItems: 2 })).toEqual(['Choose at least 2']);
  expect(await lines({ minItems: 2, maxItems: 3 })).toEqual(['Choose 2 to 3']);
});

test('one field with choices is also answered in the input row, and a required list may be empty', () => {
  const view = (schema: object) => {
    const details = { requestedSchema: schema };
    const data = { input: { question: 'Which?', options: [], details } };
    return approvalView({ ...permission(), kind: 'input', data } as never)!;
  };
  const one = view({ properties: { database: { type: 'string', enum: ['SQLite'] } } });
  expect(one.reply).toEqual({ field: 'database' });
  expect(one.form).toHaveLength(1);
  const list = { type: 'array', items: { type: 'string', enum: ['a'] } };
  const required = view({ properties: { pick: list }, required: ['pick'] });
  expect(formContent(required.form!, {})).toEqual({ pick: [] });
});

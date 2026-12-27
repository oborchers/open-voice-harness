import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import type { JsonValue, PendingInput, RequestAnswer } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { formContent, formFields } from '../../apps/web/state/forms';
import { answer } from '../../packages/agents/src/answer';
import forms from '../fixtures/elicitation-forms.json';
import { timers } from './agent-helper';
import { clock, harness } from './helpers';

/** Asks one form question and answers it by the voice tool or as the card on screen does. */
function ask(schema: JsonValue) {
  const h = harness();
  const session = h.store.resume('/test');
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: timers().scheduler,
    attention: new StateAttention(() => ({ count: 1, summary: 'pending' })),
  });
  const input: PendingInput = {
    requestId: parseId('req', h.ids.next('req')),
    source: 'agent',
    correlationId: '1',
    kind: 'input',
    question: 'Which?',
    options: [],
    details: { mode: 'form', requestedSchema: schema },
  };
  const forwarded: RequestAnswer[] = [];
  inputs.add(input, (value) => {
    forwarded.push(value);
    return Promise.resolve();
  });
  const reply = (content: JsonValue) =>
    answer(
      {
        agents: { steer: () => Promise.reject(new Error('unused')) },
        prompt: () => {
          throw new Error('unused');
        },
        answer: (value) => inputs.answerVoice(value),
      },
      { id: input.requestId, content_json: JSON.stringify(content) },
    );
  const stored = () => h.store.record(input.requestId);
  /** The card on screen sends its content without a tool in between. */
  const send = (content: JsonValue) =>
    inputs.answer({ requestId: input.requestId, outcome: 'answered', content });
  return { reply, send, forwarded, stored, close: () => (inputs.close(), h.store.close()) };
}

async function accepts(schema: JsonValue, content: JsonValue) {
  const asked = ask(schema);
  await asked.reply(content);
  expect(asked.forwarded[0]?.content).toEqual(content);
  expect(asked.stored()).toMatchObject({ state: 'resolved', data: { answer: { content } } });
  asked.close();
}

async function rejects(schema: JsonValue, content: JsonValue) {
  const asked = ask(schema);
  // eslint-disable-next-line @typescript-eslint/await-thenable
  await expect(asked.reply(content)).rejects.toThrow(/form/i);
  expect(asked.forwarded).toEqual([]);
  expect(asked.stored()?.state).toBe('open');
  asked.close();
}

test('a multi-select of claude-agent-acp takes one, several, none and an own answer', async () => {
  await accepts(forms.claudeOne, { question_0: ['Lint'] });
  await accepts(forms.claudeOne, { question_0: ['Lint', 'Build'] });
  await accepts(forms.claudeOne, { question_0: [] });
  await accepts(forms.claudeOne, { question_0_custom: 'Only the smoke test' });
  await accepts(forms.claudeOne, { question_0: ['Build'], question_0_custom: 'and the docs' });
  await rejects(forms.claudeOne, { question_0: ['Deploy'] });
  await rejects(forms.claudeOne, { question_0: ['Lint', 'Deploy'] });
  await rejects(forms.claudeOne, { question_0: 'Lint' });
  await rejects(forms.claudeOne, { question_0: [1] });
});

test('single and multi-select together take only listed choices', async () => {
  await accepts(forms.claudeTwo, { question_0: 'SQLite', question_1: ['Lint', 'Unit tests'] });
  await accepts(forms.claudeTwo, { question_0_custom: 'DuckDB', question_1: ['Lint'] });
  await rejects(forms.claudeTwo, { question_0: 'DuckDB' });
  await rejects(forms.claudeTwo, { question_0: ['SQLite'] });
});

test('a question of codex-acp takes a listed choice with its note', async () => {
  await accepts(forms.codexAsk, { database: 'Postgres' });
  await accepts(forms.codexAsk, { database: 'None of the above', database_note: 'DuckDB' });
  await rejects(forms.codexAsk, { database: 'DuckDB' });
  await rejects(forms.codexAsk, { database_note: 'DuckDB' });
  const named = {
    type: 'object',
    properties: { checks: { type: 'array', items: forms.codexNamedItems } },
  };
  await accepts(named, { checks: ['lint', 'unit'] });
  await rejects(named, { checks: ['Lint'] });
});

test('every selection shape of an MCP form is held to its choices and counts', async () => {
  const titled = [
    { const: 'a', title: 'First' },
    { const: 'b', title: 'Second' },
    { const: 'c', title: 'Third' },
  ];
  const single = (field: JsonValue) => ({ type: 'object', properties: { pick: field } });
  for (const schema of [
    single({ type: 'string', enum: ['a', 'b'] }),
    single({ type: 'string', enum: ['a', 'b'], enumNames: ['First', 'Second'] }),
    single({ type: 'string', oneOf: titled }),
    single({ type: 'string', anyOf: titled }),
  ]) {
    await accepts(schema, { pick: 'a' });
    await rejects(schema, { pick: 'First' });
    await rejects(schema, { pick: ['a'] });
  }
  for (const items of [{ type: 'string', enum: ['a', 'b', 'c'] }, { anyOf: titled }]) {
    const schema = single({ type: 'array', minItems: 1, maxItems: 2, items });
    await accepts(schema, { pick: ['a'] });
    await accepts(schema, { pick: ['a', 'c'] });
    await rejects(schema, { pick: [] });
    await rejects(schema, { pick: ['a', 'b', 'c'] });
    await rejects(schema, { pick: ['d'] });
  }
});

test('the screen offers the choices by title and sends only a complete answer', () => {
  const form = formFields(forms.claudeTwo)!;
  expect(form.map(({ kind, label }) => [kind, label])).toEqual([
    ['one', 'Database'],
    ['text', 'Other'],
    ['many', 'Checks'],
    ['text', 'Other'],
  ]);
  expect(formContent(form, {})).toBeUndefined();
  expect(
    formContent(form, {
      question_0: { picked: [1], written: '' },
      question_0_custom: { picked: [], written: '  ' },
      question_1: { picked: [1, 0], written: '' },
    }),
  ).toEqual({ question_0: 'Postgres', question_1: ['Lint', 'Unit tests'] });
  const note = { database_note: { picked: [], written: 'DuckDB' } };
  expect(formContent(formFields(forms.codexAsk)!, note)).toBeUndefined();

  const counted = formFields({
    properties: {
      pick: { type: 'array', minItems: 2, items: { type: 'string', enum: ['a', 'b'] } },
      named: { type: 'string', enum: ['x'], enumNames: ['Ex'] },
    },
  })!;
  expect(counted[1]!.options).toEqual([{ value: 'x', label: 'Ex', detail: '' }]);
  expect(formContent(counted, { pick: { picked: [0], written: '' } })).toBeUndefined();
  expect(formContent(counted, { pick: { picked: [0, 1], written: '' } })).toEqual({
    pick: ['a', 'b'],
  });

  expect(formFields({ properties: { path: { type: 'string' } } })).toBeUndefined();
  expect(
    formFields({ properties: { flag: { type: 'boolean' }, pick: { enum: ['a'] } } }),
  ).toBeUndefined();
  expect(formFields(undefined)).toBeUndefined();
});

test('an own answer in a choice field is told the way and then goes through, by both paths', async () => {
  const cases = [
    {
      schema: forms.claudeTwo,
      wrong: { question_0: 'DuckDB' },
      says: 'Invalid form field "question_0". Allowed values: "SQLite", "Postgres". Put an own answer in the free text field "question_0_custom", not here.',
      right: { question_0_custom: 'DuckDB' },
    },
    {
      schema: forms.claudeOne,
      wrong: { question_0: ['Only the smoke test'] },
      says: 'Invalid form array "question_0". Give a list from: "Lint", "Unit tests", "Build". Put an own answer in the free text field "question_0_custom", not here.',
      right: { question_0_custom: 'Only the smoke test' },
    },
    {
      schema: forms.codexAsk,
      wrong: { database_note: 'DuckDB' },
      says: 'Required form field "database" missing. Allowed values: "SQLite", "Postgres", "None of the above". Put an own answer in the free text field "database_note", not here. "database" still needs one of its values.',
      right: { database: 'None of the above', database_note: 'DuckDB' },
    },
  ];
  for (const { schema, wrong, says, right } of cases)
    for (const path of ['reply', 'send'] as const) {
      const asked = ask(schema);
      // eslint-disable-next-line @typescript-eslint/await-thenable
      await expect(asked[path](wrong)).rejects.toThrow(says);
      await asked[path](right);
      expect(asked.forwarded.map(({ content }) => content)).toEqual([right]);
      asked.close();
    }
});

test('a rejection names counts and fields and cuts long material', async () => {
  const values = Array.from({ length: 12 }, (_, index) => `v${index}`);
  const long = 'x'.repeat(200);
  const schema = {
    type: 'object',
    properties: {
      pick: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', enum: values } },
      long: { type: 'string', enum: [long] },
      count: { type: 'integer' },
    },
  };
  const asked = ask(schema);
  const says = async (content: JsonValue, message: string) => {
    // eslint-disable-next-line @typescript-eslint/await-thenable
    await expect(asked.reply(content)).rejects.toThrow(message);
  };
  await says(
    { pick: [] },
    'Give a list of at least 1 and at most 2 from: "v0", "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9" and 2 more.',
  );
  await says({ long: 'no' }, `Allowed values: "${'x'.repeat(79)}….`);
  await says({ count: 'two' }, 'Invalid form field "count". It takes a value of type "integer".');
  await says({ other: 1 }, 'Unknown form field "other". Fields: "pick", "long", "count".');
  await says('text', 'Form object required. Fields: "pick", "long", "count".');
  asked.close();
});

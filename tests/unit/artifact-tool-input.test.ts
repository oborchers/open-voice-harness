import { expect, test } from 'bun:test';
import { EffectGate, externalEnvelope } from '@ovh/core';
import type { PendingInputs } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, PendingInput, RequestAnswer, ToolBoundary } from '@ovh/core/contracts';
import { Tools, definition } from '@ovh/tools';
import { builtinApproval } from '../../packages/server/src/bootstrap/builtin-approval';
import { toolInputs } from '../../packages/server/src/bootstrap/artifact-tool-input';
import { harness } from './helpers';

function setup() {
  const { store, ids } = harness();
  const session = store.create('/test').id;
  const { id } = store.artifacts.create(session, {
    id: parseId('art', 'art_01K00000000000000000000000'),
    title: 'Draft',
    text: 'The wording.',
    changedBy: { kind: 'model' },
  });
  const mcp = {
    source: (name: string) => (name === 'notes__save' ? 'mcp:notes/save' : 'mcp:catalog'),
  };
  const resolve = toolInputs(store, session, mcp, () => 'worker');
  const call = (name: string, input: JsonValue, providerCallId = 'call') => ({
    name,
    input,
    scope: 'live:1',
    providerCallId,
  });
  const one = (name: string, input: JsonValue) => resolve([call(name, input)])[0]!;
  return { store, ids, session, id, ref: `{{${id}@1}}`, resolve, call, one };
}

test('every text value of a call that hands text over is filled in one pass', () => {
  const h = setup();
  const nested = { notes: [h.ref, { text: `> ${h.ref} <` }], count: 2, empty: null };
  expect(h.one('notes__save', nested).input).toEqual({
    notes: ['The wording.', { text: '> The wording. <' }],
    count: 2,
    empty: null,
  });
  expect(h.one('agent_submit', { agent: null, prompt: h.ref }).input).toEqual({
    agent: 'worker',
    prompt: 'The wording.',
  });
  h.store.close();
});

test('other calls and unreadable arguments stay as written', () => {
  const h = setup();
  for (const [name, input] of [
    ['artifact', { action: 'open', text: h.ref }],
    ['bash', { command: h.ref }],
    ['answer', { id: 'msg_01K00000000000000000000000', text: h.ref }],
    ['mcp_call', { name: 'notes__save', arguments: `{"text": "${h.ref}"` }],
    ['mcp_call', { name: 'notes__save', arguments: '{ "text": "as typed" }' }],
  ] as const)
    expect(h.one(name, input)).toEqual(h.call(name, input));
  h.store.close();
});

test('a reference that is not well formed rejects the call and names the right one', () => {
  const h = setup();
  const repeat = `Repeat the call once with ${h.ref}. To pass only the ID, write it without braces.`;
  const shown = `The one shown is ${h.ref}.`;
  for (const [written, hint] of [
    [`{{${h.id}}}`, repeat],
    [`{{${h.id}@}}`, repeat],
    [`{{${h.id}@latest}}`, repeat],
    [`{{ ${h.id}@1 }}`, repeat],
    [`{{${h.id.slice(0, -1)}@1}}`, shown],
    ['{{art_1@2}}', shown],
  ] as const) {
    const input = { text: `Before ${written} after` };
    expect(h.one('notes__save', input)).toEqual({
      ...h.call('notes__save', input),
      rejection: `Nothing was sent. ${written} is not a valid reference. ${hint}`,
    });
    // One bad reference holds the whole call back, next to a good one as well.
    expect(h.one('notes__save', { text: `${h.ref} ${written}` }).rejection).toContain(written);
  }
  const plain = { text: '{{name}}, {{ artist }}, {art_1} and art_1@2' };
  expect(h.one('notes__save', plain)).toEqual(h.call('notes__save', plain));
  h.store.close();
});

test('an approval question shows the text that is sent after it', async () => {
  const h = setup();
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(h.store, h.session, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => 'call_next',
    event: () => {},
    before: () => Promise.resolve({ allowed: true, reason: '' }),
  };
  const registry = new Tools(boundary);
  const sent: JsonValue[] = [];
  registry.register(
    definition('notes__save', 'Save a note', { text: { type: 'string' } }),
    (input) => {
      sent.push(input);
      return Promise.resolve('saved');
    },
  );
  // None of the four ways out asks in Open Voice Harness. Force the real prompt to read it.
  const approval = builtinApproval({
    store: h.store,
    sessionId: h.session,
    loaded: {
      cwd: '/test',
      config: {
        values: {
          profile: {
            strings: {
              builtin_approval_question: 'Allow {tool} in {folder} once?',
              builtin_approval_allow: 'Allow once',
              builtin_approval_deny: 'Deny',
            },
          },
        },
      },
    } as unknown as Parameters<typeof builtinApproval>[0]['loaded'],
  });
  const prompts: PendingInput[] = [];
  approval.bind({
    add: (prompt: PendingInput, answer: (value: RequestAnswer) => Promise<void>) => {
      prompts.push(prompt);
      void answer({ requestId: prompt.requestId, outcome: 'answered', optionId: 'allow' });
    },
    expireRequest: () => {},
  } as unknown as PendingInputs);
  const gate = new EffectGate({
    store: h.store,
    sessionId: h.session,
    identity: h.ids,
    executor: registry,
    boundary,
    approval: { ...approval, required: () => true },
  });
  const { input } = h.one('notes__save', { text: h.ref });
  await gate.run({ ...h.call('notes__save', input), providerGen: 1 }, () => true, {
    signal: new AbortController().signal,
  });
  expect(prompts.map(({ details }) => details)).toMatchObject([
    { rawInput: { text: 'The wording.' } },
  ]);
  expect(sent).toEqual([{ text: 'The wording.' }]);
  h.store.close();
});

test('a call the journal knows keeps the text it was accepted with', () => {
  const h = setup();
  const raw = { text: h.ref };
  h.store.putRecord({
    id: parseId('call', 'call_01K00000000000000000000000'),
    sessionId: h.session,
    state: 'succeeded',
    data: {
      scope: 'live:1',
      providerCallId: 'call',
      providerGen: 1,
      name: 'notes__save',
      input: { text: 'The accepted wording.' },
    },
  });
  expect(h.one('notes__save', raw).input).toEqual({ text: 'The accepted wording.' });
  const [other] = h.resolve([h.call('notes__save', raw, 'another')]);
  expect(other!.input).toEqual({ text: 'The wording.' });
  h.store.close();
});

test('only a change earlier in the same step holds a reference back', () => {
  const h = setup();
  const send = h.call('notes__save', { text: h.ref }, 'send');
  const change = h.call('artifact', { action: 'edit', id: h.id }, 'change');
  expect(h.resolve([change, send])[1]!.rejection).toContain('changes in this same step');
  expect(h.resolve([send, change])[0]!.input).toEqual({ text: 'The wording.' });
  h.store.close();
});

test('a delete earlier in the same step keeps the old wording from being sent', () => {
  const h = setup();
  const remove = h.call('artifact', { action: 'delete', id: h.id }, 'remove');
  const send = h.call('notes__save', { text: h.ref }, 'send');
  const [, held] = h.resolve([remove, send]);
  expect(held!.rejection).toBe(`Nothing was sent. ${h.id} is deleted in this same step.`);
  expect(JSON.stringify(held)).not.toContain('The wording.');
  h.store.close();
});

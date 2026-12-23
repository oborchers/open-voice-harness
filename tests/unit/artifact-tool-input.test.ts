import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue } from '@ovh/core/contracts';
import { toolInputs } from '../../packages/server/src/bootstrap/artifact-tool-input';
import { harness } from './helpers';

function setup() {
  const { store } = harness();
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
  return { store, session, id, ref: `{{${id}@1}}`, resolve, call, one };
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

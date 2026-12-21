import { expect, test } from 'bun:test';
import type { TranscriptInput } from '@ovh/core/contracts';
import { harness } from './helpers';

function call() {
  const { store } = harness();
  const { id } = store.resume('/project');
  store.claimVoice(id, 0, { token: 'resume', newStart: true }, { hash: (text) => text });
  const start = store.voice.transcriptStart(id)!;
  const add = (input: Partial<TranscriptInput> & Pick<TranscriptInput, 'role' | 'text'>) =>
    store.transcript(id, {
      origin: 'voice',
      hearing: input.role === 'user' ? 'received' : 'played',
      ...input,
    })!;
  const user = (text: string, extra: Partial<TranscriptInput> = {}) =>
    add({ role: 'user', text, ...extra });
  const model = (text: string, responseId: string, extra: Partial<TranscriptInput> = {}) =>
    add({ role: 'assistant', text, providerGen: 1, responseId, ...extra });
  const result = () =>
    add({
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text: '',
      toolEvent: { kind: 'tool_result', tool: 'mcp_discover', state: 'completed' },
    });
  const proof = (response = { providerGen: 1, responseId: 'call-response' }) =>
    store.conversations.userTranscript(id, { start, response });
  return { store, id, user, model, result, proof };
}
const texts = (proof: { entries: { text: string }[] }) => proof.entries.map(({ text }) => text);

test('the proof keeps the last user turn when the model speaks a bridge in another response', () => {
  const { store, user, model, proof } = call();
  try {
    user('Old request.');
    const answer = model('Done.', 'answer');
    user('Yes, post it.');
    user('And tag Jana.');
    model('I will pass that on.', 'bridge');
    const result = proof();
    expect(texts(result)).toEqual(['Yes, post it.', 'And tag Jana.']);
    expect(result).toMatchObject({ none: false, sinceSequence: answer.sequence });
  } finally {
    store.close();
  }
});

test('several calls of one round carry the same proof', () => {
  const { store, user, model, proof } = call();
  try {
    model('Hello.', 'greeting');
    user('Send both.');
    model('One moment.', 'bridge');
    const first = proof();
    model('Still working.', 'second-bridge');
    const second = proof({ providerGen: 1, responseId: 'other-call-response' });
    expect({ ...second, requestedAt: '' }).toEqual({ ...first, requestedAt: '' });
    expect(texts(first)).toEqual(['Send both.']);
  } finally {
    store.close();
  }
});

test('an interruption counts the new words and leaves the answered turn out', () => {
  const { store, user, model, proof } = call();
  try {
    user('First question.');
    const cut = model('The answer starts with', 'cut', { hearing: 'interrupted' });
    user('No, I mean the other draft.');
    model('Understood.', 'bridge');
    const result = proof();
    expect(texts(result)).toEqual(['No, I mean the other draft.']);
    expect(result.sinceSequence).toBe(cut.sequence);
  } finally {
    store.close();
  }
});

test('a tool result between the bridge and the call keeps the user turn open', () => {
  const { store, user, model, result, proof } = call();
  try {
    user('Post it.');
    model('Let me look.', 'bridge');
    result();
    expect(texts(proof())).toEqual(['Post it.']);
  } finally {
    store.close();
  }
});

test('words answered after a tool result are not carried into a later call', () => {
  const { store, user, model, result, proof } = call();
  try {
    user('Post it.');
    result();
    const answer = model('It is posted.', 'answer');
    expect(proof()).toMatchObject({ entries: [], none: true, sinceSequence: answer.sequence });
    user('Now delete it.');
    expect(texts(proof())).toEqual(['Now delete it.']);
  } finally {
    store.close();
  }
});

test('nothing spoken in this call gives an empty proof', () => {
  const { store, model, proof } = call();
  try {
    model('Welcome.', 'greeting');
    model('Anything else?', 'bridge');
    expect(proof()).toMatchObject({ entries: [], none: true });
  } finally {
    store.close();
  }
});

test('typed words after a bridge stay in a typed-only proof and voice words stay out', () => {
  const { store, id, user, model } = call();
  try {
    user('Voice words.');
    const typed = user('Typed approval.', { origin: 'typed' });
    model('Passing it on.', 'bridge');
    const result = store.conversations.userTranscript(id, { typedOnly: true });
    expect(texts(result)).toEqual(['Typed approval.']);
    expect(result.entries[0]!.sequence).toBe(typed.sequence);
  } finally {
    store.close();
  }
});

test('a long turn before a bridge is reported as references, not as text', () => {
  const { store, user, model, proof } = call();
  try {
    const rows = Array.from({ length: 65 }, () => user('Go on.'));
    model('One moment.', 'bridge');
    const result = proof();
    expect(result).toMatchObject({ none: false, overflow: true, entries: [] });
    expect([...(result.references ?? [])]).toEqual(
      rows.map(({ sequence }) => ({ sequence, id: String(sequence) })),
    );
  } finally {
    store.close();
  }
});

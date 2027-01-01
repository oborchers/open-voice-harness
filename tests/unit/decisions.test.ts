/** Decisions of a working folder: versions, answers, approvals, what is sent on and what is similar. */
import { expect, test } from 'bun:test';
import { DecisionMissing, DecisionRefused, parseDecisionPut } from '@ovh/core';
import {
  parseId,
  type DecisionAnswer,
  type DecisionPut,
  type DecisionReport,
} from '@ovh/core/contracts';
import { clock, harness } from './helpers';

const folder = '/project';
const artifactId = parseId('art', `art_${'1'.repeat(26)}`);
const agent = { principal: 'agent-a', name: 'website' };
const other = { principal: 'agent-b', name: 'shop' };

const choice: DecisionPut = {
  key: 'tiles',
  form: 'choice',
  question: 'Which floor tiles do we order for the kitchen?',
  topic: 'Kitchen renovation',
  options: [
    { id: 'A', label: 'Grey' },
    { id: 'B', label: 'White' },
  ],
};
const approval: DecisionPut = {
  key: 'order-mail',
  form: 'approval',
  question: 'Send the order to the supplier?',
  options: [
    { id: 'A', label: 'Send' },
    { id: 'B', label: 'Do not send' },
  ],
  approval: { action: 'send this mail', recipients: ['supplier@example.com'], text: 'Hello' },
};

function setup() {
  let now = Date.parse(clock.now());
  const { store } = harness(undefined, { now: () => new Date(now).toISOString() });
  const { decisions } = store.workspace;
  let requests = 0;
  return {
    store,
    decisions,
    later: (days: number) => {
      now += days * 24 * 60 * 60 * 1000;
    },
    put: (input: DecisionPut, by = agent) => decisions.put(folder, input, by),
    answer: (id: string, input: Omit<DecisionAnswer, 'request_id'>) =>
      decisions.answer(folder, id, { request_id: `r${++requests}`, ...input }),
    report: (id: string, input: DecisionReport, by = agent) =>
      decisions.report(folder, id, input, by),
    /** What the sender reads, which sends it on. */
    read: (after = 0, by = agent) => decisions.entries(folder, { after }, by).entries,
  };
}
const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    if (error instanceof DecisionRefused) return error.message;
    throw error;
  }
  throw new Error('Nothing was refused');
};

test.each<[string, Record<string, unknown>]>([
  [
    'Option IDs must differ',
    {
      options: [
        { id: 'A', label: 'x' },
        { id: 'A', label: 'y' },
      ],
    },
  ],
  ['The form fields needs fields', { form: 'fields', options: undefined }],
  [
    'Field IDs must differ',
    {
      form: 'fields',
      options: undefined,
      fields: [
        { id: 'a', label: 'A' },
        { id: 'a', label: 'B' },
      ],
    },
  ],
  ['approval belongs to the form approval', { form: 'approval' }],
  ['approval belongs to the form approval', { approval: approval.approval! }],
  ['at least two options', { ...approval, options: [{ id: 'A', label: 'Send' }] }],
  [
    'an option that does not approve',
    {
      ...approval,
      options: [
        { id: 'A', label: 'Send', approves: true },
        { id: 'B', label: 'Send later', approves: true },
      ],
    },
  ],
])('a decision that lacks what its form needs is rejected: %s', (message, change) => {
  const { put } = setup();
  expect(() => put({ ...choice, ...change })).toThrow(message);
});

test.each<[DecisionPut, Partial<DecisionAnswer>, Partial<DecisionAnswer>, string]>([
  [choice, { option_ids: ['A', 'B'] }, { option_ids: ['B'] }, 'Choose one option'],
  [{ ...choice, form: 'multiple' }, {}, { option_ids: ['A', 'B'] }, 'Choose options'],
  [
    { key: 'f', form: 'fields', question: 'Which size?', fields: [{ id: 'size', label: 'Size' }] },
    { values: {} },
    { values: { size: '60' } },
    'Fill in the fields',
  ],
  [
    { key: 'g', form: 'fields', question: 'Which size?', fields: [{ id: 'size', label: 'Size' }] },
    { values: { colour: 'red' } },
    { values: { size: '60' } },
    'Unknown field',
  ],
  [
    { key: 'a', form: 'action', question: 'Sign the offer.' },
    { option_ids: ['A'] },
    {},
    'Unknown option',
  ],
])('each form takes its own answer: %#', (input, wrong, right, message) => {
  const { put, answer } = setup();
  const { id } = put(input).decision;
  expect(() => answer(id, { revision: 1, kind: 'answer', ...wrong })).toThrow(message);
  const answered = answer(id, { revision: 1, kind: 'answer', ...right });
  expect(answered).toMatchObject({
    state: 'answered',
    passed_on: false,
    answer: { kind: 'answer', channel: 'hand', ...right },
  });
});

test('the same key changes the decision and only a new question opens it again', () => {
  const { put, answer } = setup();
  const first = put(choice).decision;
  expect(put(choice).decision).toEqual(first);
  answer(first.id, { revision: 1, kind: 'answer', option_ids: ['A'] });
  // A label of the sender changes nothing that the user answered.
  const moved = put({ ...choice, topic: 'Kitchen', source_revision: '7' }).decision;
  expect(moved).toMatchObject({ id: first.id, revision: 1, state: 'answered' });
  const renewed = put({ ...choice, question: 'Which tiles for the hall?' }).decision;
  expect(renewed).toMatchObject({ id: first.id, revision: 2, state: 'open' });
  expect(renewed.answer).toBeUndefined();
  expect(refusal(() => answer(first.id, { revision: 1, kind: 'answer', option_ids: ['A'] }))).toBe(
    'The question has changed',
  );
  expect(() => put(choice, other)).toThrow('Another sender uses this key');
});

test('a question back waits for the reply of the sender, and later keeps the decision open', () => {
  const { put, answer, report, read } = setup();
  const { id } = put(choice).decision;
  expect(() => answer(id, { revision: 1, kind: 'question' })).toThrow('A question needs text');
  expect(answer(id, { revision: 1, kind: 'question', text: 'What do they cost?' }).state).toBe(
    'clarifying',
  );
  const [asked] = read();
  const replied = report(id, { kind: 'reply', entry: asked!.seq, revision: 1, text: '40 each' });
  expect(replied).toMatchObject({ state: 'open', report: '40 each' });
  expect(replied.answer).toBeUndefined();
  const until = '2026-12-12T08:00:00.000Z';
  const postponed = answer(id, { revision: 1, kind: 'later', until });
  expect(postponed).toMatchObject({ state: 'open', snoozed_until: until, answer: { until } });
  const entry = postponed.answer!.seq;
  expect(report(id, { kind: 'confirmed', entry, revision: 1 }).snoozed_until).toBe(until);
  const refused = report(id, { kind: 'rejected', entry, revision: 1, text: 'Too late' });
  expect(refused.snoozed_until).toBeUndefined();
});

test('an answer is sent on once its sender reads it, and then only a new answer changes it', () => {
  const { put, answer, read, decisions } = setup();
  const { id } = put(choice).decision;
  answer(id, { revision: 1, kind: 'answer', option_ids: ['A'] });
  // The user reading sends nothing on.
  expect(decisions.entries(folder, {}).entries).toHaveLength(1);
  expect(decisions.get(folder, id).passed_on).toBe(false);
  // Neither an answer that was replaced nor one that was cancelled reaches the sender.
  answer(id, { revision: 1, kind: 'answer', option_ids: ['B'] });
  expect(answer(id, { revision: 1, kind: 'revoke' }).state).toBe('open');
  expect(read()).toEqual([]);
  expect(decisions.entries(folder, {}).entries.map(({ kind }) => kind)).toEqual([
    'answer',
    'answer',
    'revoke',
  ]);
  answer(id, { revision: 1, kind: 'answer', option_ids: ['A'] });
  expect(read().map(({ option_ids }) => option_ids)).toEqual([['A']]);
  expect(decisions.get(folder, id).passed_on).toBe(true);
  expect(refusal(() => answer(id, { revision: 1, kind: 'revoke' }))).toContain('sent on');
  expect(refusal(() => answer(id, { revision: 1, kind: 'later' }))).toContain('new answer');
  const changed = answer(id, { revision: 1, kind: 'answer', option_ids: ['B'] });
  expect(changed).toMatchObject({ state: 'answered', passed_on: true });
});

test('a changed answer names the one its sender read, and reports on the old one are refused', () => {
  const { put, answer, report, read } = setup();
  const { id } = put({ ...choice, needs_confirmation: true }).decision;
  const pick = (option: string) =>
    answer(id, { revision: 1, kind: 'answer', option_ids: [option] });
  const first = pick('A').answer!.seq;
  read();
  report(id, { kind: 'confirmed', entry: first, revision: 1 });
  const second = pick('B');
  expect(second).toMatchObject({ state: 'submitted', answer: { replaces: first } });
  expect(refusal(() => report(id, { kind: 'done', entry: first, revision: 1 }))).toBe(
    'This is not the current answer',
  );
  // Changed again before it was read: the sender still knows only the first one.
  const third = pick('A').answer!;
  expect(third.replaces).toBe(first);
  expect(read(first).map(({ seq }) => seq)).toContain(third.seq);
  report(id, { kind: 'done', entry: third.seq, revision: 1, text: 'Ordered' });
  // After done a new answer opens it again, and the sender says what is still possible.
  const late = pick('B');
  expect(late).toMatchObject({ state: 'submitted', answer: { replaces: third.seq } });
  expect(late.report).toBeUndefined();
  const entry = late.answer!.seq;
  const failed = report(id, { kind: 'failed', entry, revision: 1, text: 'Already ordered' });
  expect(failed).toMatchObject({ state: 'failed', report: 'Already ordered' });
  expect(refusal(() => pick('A'))).toBe('The decision is failed');
});

test('a postponed answer that the sender read is cancelled with an entry it also reads', () => {
  const { put, answer, read } = setup();
  const { id } = put(choice).decision;
  expect(refusal(() => answer(id, { revision: 1, kind: 'revoke' }))).toContain('no answer');
  answer(id, { revision: 1, kind: 'later' });
  read();
  answer(id, { revision: 1, kind: 'revoke' });
  expect(read().map(({ kind }) => kind)).toEqual(['later', 'revoke']);
});

test('an approval names the content that was shown and cannot be changed after it', () => {
  const { put, answer, report, read } = setup();
  const first = put(approval).decision;
  const shown = { shown_by: 'screen' as const, shown_at: clock.now() };
  const unseen = { revision: 1, kind: 'answer' as const, option_ids: ['A'] };
  const yes = { ...unseen, ...shown, shown_revision: 1 };
  expect(() => answer(first.id, unseen)).toThrow('how this version was shown');
  expect(() => answer(first.id, { ...yes, shown_revision: 2 })).toThrow('how this version');
  expect(() => answer(first.id, { revision: 1, kind: 'answer' })).toThrow('takes one option');
  expect(refusal(() => answer(first.id, yes))).toContain('content to approve has changed');
  const changed = put({
    ...approval,
    approval: { ...approval.approval!, recipients: ['other@example.com'] },
  }).decision;
  expect(changed.revision).toBe(2);
  expect(changed.fingerprint).not.toBe(first.fingerprint);
  const old = { ...yes, revision: 2, shown_revision: 2, fingerprint: first.fingerprint! };
  expect(refusal(() => answer(first.id, old))).toContain('content to approve');
  const given = { ...yes, revision: 2, shown_revision: 2, fingerprint: changed.fingerprint! };
  const approved = answer(first.id, given);
  const evidence = { fingerprint: changed.fingerprint, ...shown, shown_revision: 2 };
  expect(approved.answer).toMatchObject(evidence);
  expect(refusal(() => answer(first.id, given))).toContain('cannot be changed');
  // The same holds once the sender did it.
  const done = put({ ...approval, key: 'done-mail' }).decision;
  const ok = { ...yes, fingerprint: done.fingerprint!, shown_revision: 1 };
  const entry = answer(done.id, ok).answer!.seq;
  report(done.id, { kind: 'done', entry, revision: 1 });
  expect(refusal(() => answer(done.id, ok))).toBe('The decision is done');
  // Until the sender has it, the user can still cancel it.
  expect(answer(first.id, { revision: 2, kind: 'revoke' }).state).toBe('open');
  answer(first.id, given);
  read();
  expect(refusal(() => answer(first.id, { revision: 2, kind: 'revoke' }))).toContain(
    'cannot be taken back',
  );
});

test('a detail of an approval is part of what is approved', () => {
  const { put, answer } = setup();
  const paying = (amount: string): DecisionPut => ({
    ...approval,
    approval: { ...approval.approval!, details: [{ label: 'Amount', value: amount }] },
  });
  const first = put(paying('120.00 EUR')).decision;
  expect(first.content.approval!.details).toEqual([{ label: 'Amount', value: '120.00 EUR' }]);
  const changed = put(paying('210.00 EUR')).decision;
  expect(changed.revision).toBe(2);
  expect(changed.fingerprint).not.toBe(first.fingerprint);
  const old = {
    revision: 2,
    kind: 'answer' as const,
    option_ids: ['A'],
    fingerprint: first.fingerprint!,
    shown_by: 'screen' as const,
    shown_revision: 2,
    shown_at: clock.now(),
  };
  expect(refusal(() => answer(first.id, old))).toContain('content to approve');
});

test('the fingerprint of an approval covers the version of an artifact that it names', () => {
  const { store, put, decisions } = setup();
  const session = store.create(folder);
  const made = store.artifacts.create(session.id, {
    id: artifactId,
    title: 'Order',
    text: 'First',
    changedBy: { kind: 'model' },
  });
  const named = { ...approval, approval: { ...approval.approval!, text: `See ${made.id}` } };
  const { id, fingerprint } = put(named).decision;
  store.artifacts.change(made, { revision: 1, text: 'Second' }, { kind: 'user' });
  expect(decisions.get(folder, id).fingerprint).not.toBe(fingerprint);
});

test('with confirmation an answer counts only after the sender confirms it', () => {
  const { put, answer, report, read } = setup();
  const { id } = put({ ...choice, needs_confirmation: true, source_revision: 'v1' }).decision;
  const first = answer(id, { revision: 1, kind: 'answer', option_ids: ['A'] });
  expect(first).toMatchObject({ state: 'submitted', answer: { source_revision: 'v1' } });
  const entry = first.answer!.seq;
  expect(refusal(() => report(id, { kind: 'confirmed', entry: entry + 1, revision: 1 }))).toBe(
    'This is not the current answer',
  );
  expect(refusal(() => report(id, { kind: 'confirmed', entry, revision: 2 }))).toBe(
    'This is not the current answer',
  );
  expect(refusal(() => report(id, { kind: 'reply', entry, revision: 1, text: 'x' }))).toContain(
    'reply does not fit',
  );
  const rejected = report(id, { kind: 'rejected', entry, revision: 1, text: 'Changed meanwhile' });
  expect(rejected).toMatchObject({ state: 'open', report: 'Changed meanwhile' });
  const second = answer(id, { revision: 1, kind: 'answer', option_ids: ['B'] }).answer!.seq;
  expect(report(id, { kind: 'confirmed', entry: second, revision: 1 }).state).toBe('answered');
  expect(report(id, { kind: 'confirmed', entry: second, revision: 1 }).state).toBe('answered');
  expect(report(id, { kind: 'done', entry: second, revision: 1 }).state).toBe('done');
  expect(refusal(() => report(id, { kind: 'failed', entry: second, revision: 1 }))).toContain(
    'failed does not fit',
  );
  expect(refusal(() => answer(id, { revision: 1, kind: 'later' }))).toBe(
    'Only a new answer changes a submitted one',
  );
  expect(refusal(() => report(id, { kind: 'closed', reason: 'withdrawn' }))).toBe(
    'The decision is done',
  );
  expect(read().map(({ kind }) => kind)).toEqual([
    'answer',
    'rejected',
    'answer',
    'confirmed',
    'confirmed',
    'done',
  ]);
});

test('a sender closes its own decision with a reason, which is never an answer', () => {
  const { put, answer, report } = setup();
  const first = put(choice).decision;
  const second = put({ ...choice, key: 'tiles-hall', question: 'Which tiles for the hall?' });
  const id = first.id;
  expect(() => report(id, { kind: 'closed' })).toThrow('closed needs a reason');
  expect(() => report(id, { kind: 'closed', reason: 'superseded' })).toThrow('superseded_by');
  expect(() => report(id, { kind: 'closed', reason: 'answered_elsewhere' })).toThrow('in text');
  expect(() => report(id, { kind: 'done' })).toThrow('names the entry');
  expect(() => report(id, { kind: 'closed', reason: 'withdrawn' }, other)).toThrow(DecisionMissing);
  expect(
    refusal(() => report(id, { kind: 'closed', reason: 'superseded', superseded_by: id })),
  ).toContain('itself');
  const closed = report(id, {
    kind: 'closed',
    reason: 'superseded',
    superseded_by: second.decision.id,
  });
  expect(closed).toMatchObject({ state: 'closed', superseded_by: second.decision.id });
  expect(report(id, { kind: 'closed', reason: 'withdrawn' })).toEqual(closed);
  expect(refusal(() => answer(id, { revision: 1, kind: 'answer', option_ids: ['A'] }))).toBe(
    'The decision is closed',
  );
  // The sender asks again under the same key.
  expect(put(choice).decision).toMatchObject({ state: 'open', revision: 2 });
});

test('a repeated request key does a call once', () => {
  const { put, decisions, report } = setup();
  const first = put({ ...choice, request_id: 'k1' });
  expect(put({ ...choice, request_id: 'k1' })).toEqual(first);
  expect(() => put({ ...choice, question: 'Other?', request_id: 'k1' })).toThrow('reused');
  const id = first.decision.id;
  const input = { revision: 1, kind: 'answer' as const, option_ids: ['A'], request_id: 'k2' };
  const answered = decisions.answer(folder, id, input);
  expect(decisions.answer(folder, id, input)).toEqual(answered);
  const done = { kind: 'done' as const, entry: answered.answer!.seq, revision: 1 };
  const reported = report(id, { ...done, request_id: 'k3' });
  expect(report(id, { ...done, request_id: 'k3' })).toEqual(reported);
  expect(decisions.entries(folder, {}).entries).toHaveLength(2);
});

test('a series numbers its decisions and keeps the place of one that changes', () => {
  const { put } = setup();
  const series = { key: 'review', edition: 'monday', title: 'Review' };
  const place = (key: string, extra: Partial<DecisionPut> = {}) =>
    put({ ...choice, key, series, ...extra }).decision.content.series?.position;
  expect([place('a'), place('b')]).toEqual([1, 2]);
  expect(place('a', { question: 'Again?' })).toBe(1);
  expect(place('a', { series: { ...series, edition: 'friday' } })).toBe(1);
  expect(place('c', { series: { ...series, position: 7 } })).toBe(7);
});

test('a new decision shows similar ones and the topics in use, the closest name first', () => {
  const { store, put, answer, report, read, later } = setup();
  const session = store.create(folder);
  store.artifacts.create(session.id, {
    id: artifactId,
    title: 'Plan',
    text: 'Plan',
    topic: 'Garden',
    changedBy: { kind: 'model' },
  });
  const open = put({ ...choice, key: 'open' }).decision;
  const answered = put({ ...choice, key: 'answered' }).decision;
  answer(answered.id, { revision: 1, kind: 'answer', option_ids: ['A'], text: 'Matt' });
  // The wording of an unread answer is still the user's alone.
  const unread = put({ ...choice, key: 'probe' }).similar;
  expect(unread?.find(({ key }) => key === 'answered')?.answer).toBeUndefined();
  read();
  report(put({ ...choice, key: 'probe' }).decision.id, { kind: 'closed', reason: 'withdrawn' });
  put({ ...choice, key: 'unrelated', question: 'Book the flights?', topic: 'Holiday' });
  const result = put(
    { ...choice, key: 'again', question: 'Order floor tiles for the kitchen?', topic: 'Kitchen' },
    other,
  );
  expect(result.similar?.map(({ key }) => key).sort()).toEqual(['answered', 'open']);
  expect(result.similar?.find(({ key }) => key === 'answered')).toMatchObject({
    sender: 'website',
    state: 'answered',
    answer: 'Grey, Matt',
  });
  expect(result.similar?.find(({ key }) => key === 'open')?.id).toBe(open.id);
  expect(result.hint).toContain('superseded');
  expect(result.topics[0]).toEqual({ topic: 'Kitchen renovation' });
  expect(result.topics.map(({ topic }) => topic).sort()).toEqual([
    'Garden',
    'Holiday',
    'Kitchen renovation',
  ]);
  // The area travels with the topic, the last used one first, and asks for no new answer.
  put({ ...choice, key: 'open', area: 'Private' });
  later(1);
  const sorted = put({ ...choice, key: 'answered', area: 'Home' });
  expect(sorted.decision).toMatchObject({ revision: 1, state: 'answered' });
  // The reply lists what was in use before this call.
  expect(sorted.topics[0]).toEqual({ topic: 'Kitchen renovation', area: 'Private' });
  later(1);
  expect(put({ ...choice, key: 'open' }).topics[0]).toEqual({
    topic: 'Kitchen renovation',
    area: 'Home',
  });
  // A change of an existing decision lists none, and an old answer is no longer near.
  expect(put({ ...choice, key: 'open' }).similar).toBeUndefined();
  later(8);
  // A later change of an old answered decision does not make its answer new again.
  put({ ...choice, key: 'answered', topic: 'Kitchen' });
  const much = put({ ...choice, key: 'much-later' });
  expect(much.similar?.map(({ key }) => key)).not.toContain('answered');
});

test('the list of the user and the log come in packets, and a sender reads only its own', () => {
  const { put, answer, decisions, read } = setup();
  const ids = Array.from(
    { length: 101 },
    (_, index) =>
      put({ ...choice, key: `k${index}`, reply_to: index ? 'main' : 'side' }).decision.id,
  );
  for (const id of ids) answer(id, { revision: 1, kind: 'answer', option_ids: ['A'] });
  const first = decisions.list(folder);
  expect(first.decisions).toHaveLength(100);
  expect(first.decisions[0]!.id).toBe(ids[100]!);
  expect(decisions.list(folder, [], first.next).decisions.map(({ id }) => id)).toEqual([ids[0]!]);
  expect(decisions.list(folder, ['open', 'closed']).decisions).toEqual([]);
  expect(() => decisions.list(folder, [], 'x')).toThrow('Invalid cursor');
  const page = decisions.entries(folder, {}, agent);
  expect(page).toMatchObject({ more: true, after: page.entries.at(-1)!.seq });
  expect(read(page.after)).toHaveLength(1);
  expect(read(0, other)).toEqual([]);
  expect(decisions.entries(folder, { reply_to: 'side' }, agent).entries).toHaveLength(1);
  expect(() => decisions.get(folder, ids[0]!, other)).toThrow(DecisionMissing);
  expect(() => decisions.get('/elsewhere', ids[0]!)).toThrow(DecisionMissing);
  expect(decisions.get(folder, ids[0]!, agent).passed_on).toBe(true);
});

test('a sender gets an answer only by reading it, whatever else it calls', () => {
  const { put, answer, decisions, report, read } = setup();
  const first = put(approval).decision;
  const yes = {
    revision: 1,
    kind: 'answer' as const,
    option_ids: ['A'],
    fingerprint: first.fingerprint!,
    shown_by: 'screen' as const,
    shown_revision: 1,
    shown_at: clock.now(),
  };
  answer(first.id, yes);
  const again = put(approval).decision;
  expect(again).toMatchObject({ state: 'answered' });
  expect(again.answer).toBeUndefined();
  // Still unread, so the user can cancel it.
  expect(answer(first.id, { revision: 1, kind: 'revoke' }).state).toBe('open');
  const given = answer(first.id, yes).answer!.seq;
  const wrong = { kind: 'done' as const, entry: given + 1, revision: 1 };
  try {
    report(first.id, wrong);
  } catch (error) {
    expect((error as DecisionRefused).decision.answer).toBeUndefined();
  }
  const closed = report(first.id, { kind: 'closed', reason: 'withdrawn' });
  expect(closed.answer).toBeUndefined();
  expect(decisions.get(folder, first.id).answer?.seq).toBe(given);
  expect(read().map(({ kind }) => kind)).toContain('answer');
  expect(put(approval).decision.revision).toBe(2);
});

test('an artifact that only an option refers to is part of what is approved', () => {
  const { store, put, decisions } = setup();
  const session = store.create(folder);
  const made = store.artifacts.create(session.id, {
    id: artifactId,
    title: 'Order',
    text: 'First',
    changedBy: { kind: 'model' },
  });
  const options: DecisionPut['options'] = [
    { id: 'A', label: 'Send', ref: made.id },
    { id: 'B', label: 'Do not send' },
  ];
  const { id, fingerprint } = put({ ...approval, options }).decision;
  store.artifacts.change(made, { revision: 1, text: 'Second' }, { kind: 'user' });
  expect(decisions.get(folder, id).fingerprint).not.toBe(fingerprint);
});

test('a named artifact that changes after the approval lets the sender ask again', () => {
  const { store, put, answer, read } = setup();
  const session = store.create(folder);
  const made = store.artifacts.create(session.id, {
    id: artifactId,
    title: 'Order',
    text: 'First',
    changedBy: { kind: 'model' },
  });
  const input = { ...approval, approval: { ...approval.approval!, text: `See ${made.id}` } };
  const { id, fingerprint } = put(input).decision;
  const yes = (revision: number, shown: string) => ({
    revision,
    kind: 'answer' as const,
    option_ids: ['A'],
    fingerprint: shown,
    shown_by: 'screen' as const,
    shown_revision: revision,
    shown_at: clock.now(),
  });
  answer(id, yes(1, fingerprint!));
  read();
  expect(put(input).decision).toMatchObject({ revision: 1, state: 'answered' });
  store.artifacts.change(made, { revision: 1, text: 'Second' }, { kind: 'user' });
  const again = put(input).decision;
  expect(again).toMatchObject({ revision: 2, state: 'open' });
  expect(answer(id, yes(2, again.fingerprint!)).state).toBe('answered');
});

test('a similar fields decision shows what was filled in', () => {
  const { put, answer, read } = setup();
  const input: DecisionPut = {
    key: 'size',
    form: 'fields',
    question: 'Which size do the floor tiles have?',
    fields: [{ id: 'size', label: 'Size' }],
  };
  const { id } = put(input).decision;
  answer(id, { revision: 1, kind: 'answer', values: { size: '60 cm' } });
  read();
  const again = put({ ...input, key: 'size-again' });
  expect(again.similar).toMatchObject([{ id, answer: 'size: 60 cm' }]);
});

test('a question without form and options is open and takes words', () => {
  const { put, answer } = setup();
  const input: DecisionPut = { key: 'colour', question: 'Which colour should the hall get?' };
  const first = put(input).decision;
  expect(first.content.form).toBe('choice');
  expect(put(input).decision).toEqual(first);
  expect(() => answer(first.id, { revision: 1, kind: 'answer' })).toThrow('Write an answer');
  const words = { revision: 1, kind: 'answer' as const, text: 'A warm white' };
  expect(answer(first.id, words).answer).toMatchObject({ text: 'A warm white' });
});

test('a question without form takes the form that its content needs', () => {
  const { put } = setup();
  const form = (input: Omit<DecisionPut, 'question'>) =>
    put({ question: 'Which one?', ...input }).decision.content.form;
  const fields: DecisionPut['fields'] = [{ id: 'amount', label: 'Amount' }];
  expect(form({ key: 'a', options: approval.options!, approval: approval.approval! })).toBe(
    'approval',
  );
  expect(form({ key: 'b', fields })).toBe('fields');
  expect(form({ key: 'c', fields, options: choice.options! })).toBe('choice');
});

test('options, fields and words combine in one question and one answer', () => {
  const { put, answer, read } = setup();
  const input: DecisionPut = {
    ...choice,
    details: [{ label: 'Budget', value: '900 EUR' }],
    fields: [{ id: 'amount', label: 'Amount in EUR' }] as NonNullable<DecisionPut['fields']>,
  };
  const { id } = put(input).decision;
  const both = { revision: 1, kind: 'answer' as const, option_ids: ['A', 'B'] };
  expect(() => answer(id, both)).toThrow('Choose one option');
  const given = { option_ids: ['B'], values: { amount: '850' }, text: 'Deliver in May' };
  answer(id, { revision: 1, kind: 'answer', ...given });
  expect(read()).toMatchObject([given]);
  // Other facts are another question.
  const changed = put({ ...input, details: [{ label: 'Budget', value: '700 EUR' }] }).decision;
  expect(changed).toMatchObject({ revision: 2, state: 'open' });
  expect(answer(id, { revision: 2, kind: 'answer', values: { amount: '650' } }).state).toBe(
    'answered',
  );
});

test('thirty options with names of the sender are answered by their names', () => {
  const { put, answer } = setup();
  const options = Array.from({ length: 30 }, (_, index) => ({
    id: `tile-sample-${index + 1}`,
    label: `Sample ${index + 1}`,
  })) as NonNullable<DecisionPut['options']>;
  const { id } = put({ ...choice, form: 'multiple', options }).decision;
  const chosen = { option_ids: ['tile-sample-1', 'tile-sample-30'] };
  expect(answer(id, { revision: 1, kind: 'answer', ...chosen }).answer).toMatchObject(chosen);
});

test('a long question with a long topic and area is kept whole', () => {
  const question = 'Which of these floor plans do we take? '.repeat(110).slice(0, 4000);
  const input = { key: 'plan', question, topic: 'T'.repeat(200), area: 'A'.repeat(200) };
  expect(setup().put(parseDecisionPut(input)).decision.content).toMatchObject(input);
  expect(() => parseDecisionPut({ ...input, question: `${question}?` })).toThrow();
});

test('a request for changes on an approval is a no with words beside it', () => {
  const { put, answer, read } = setup();
  const options: DecisionPut['options'] = [
    { id: 'send', label: 'Send', approves: true },
    { id: 'change', label: 'Change it first' },
  ];
  const { id, fingerprint } = put({ ...approval, options }).decision;
  const given = { option_ids: ['change'], text: 'change: shorter' };
  answer(id, {
    revision: 1,
    kind: 'answer',
    ...given,
    fingerprint: fingerprint!,
    shown_by: 'screen',
    shown_revision: 1,
    shown_at: clock.now(),
  });
  expect(read()).toMatchObject([given]);
});

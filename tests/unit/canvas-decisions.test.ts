/** Decisions enter the inbox of the canvas and leave the canvas once they ask for nothing. */
import { expect, test } from 'bun:test';
import type { DecisionPut, DecisionReport } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';

const author = { principal: 'planner', name: 'planner' };
const question: DecisionPut = {
  key: 'tiles',
  form: 'choice',
  question: 'Which tiles?',
  options: [
    { id: 'A', label: 'Grey' },
    { id: 'B', label: 'White' },
  ],
};

function asked(on = true) {
  const made = canvas();
  made.store.workspace.followPreview(() => on);
  const { decisions } = made.store.workspace;
  const put = (extra: Partial<DecisionPut> = {}) =>
    decisions.put('/project', { ...question, ...extra }, author).decision;
  let requests = 0;
  const answer = (id: string, option = 'A') =>
    decisions.answer('/project', id, {
      revision: decisions.get('/project', id).revision,
      kind: 'answer',
      option_ids: [option],
      request_id: `answer-${++requests}`,
    });
  const report = (
    id: string,
    kind: DecisionReport['kind'],
    extra: Partial<DecisionReport> = {},
  ) => {
    const { answer: entry, revision } = decisions.get('/project', id, author);
    const current = kind === 'closed' ? {} : { entry: entry!.seq, revision };
    return decisions.report('/project', id, { kind, ...current, ...extra }, author);
  };
  const items = () => made.run({ action: 'list' }, user).items;
  const shown = () => items().map(({ ref, on_canvas }) => [ref, on_canvas]);
  return { ...made, decisions, put, answer, report, items, shown };
}

test('a new decision waits in the inbox under the name of its sender', () => {
  const { put, items, run } = asked();
  const { id } = put({ sender: 'website' });
  expect(items()).toMatchObject([
    { ref: id, number: 1, kind: 'decision', title: 'Which tiles?', on_canvas: false },
  ]);
  expect(run({ action: 'list', since: 0 }, user).changes).toMatchObject([{ author: 'website' }]);
});

test('with the preview off a decision does not enter', () => {
  const { put, shown } = asked(false);
  put();
  expect(shown()).toEqual([]);
});

test.each(['done', 'failed'] as const)('an answered decision stays and leaves with %s', (kind) => {
  const { put, answer, report, run, shown } = asked();
  const { id } = put();
  run({ action: 'open', ref: id }, user);
  answer(id);
  expect(shown()).toEqual([[id, true]]);
  report(id, kind);
  expect(shown()).toEqual([]);
  // It left for good: no undo brings the window back.
  expect(() => run({ action: 'undo' }, user)).toThrow('nothing to take back');
});

test('a withdrawn decision leaves the inbox', () => {
  const { put, report, shown } = asked();
  const { id } = put();
  report(id, 'closed', { reason: 'withdrawn' });
  expect(shown()).toEqual([]);
  put();
  expect(shown()).toEqual([[id, false]]);
});

test('another answer after done brings the decision back into the inbox', () => {
  const { put, answer, report, run, shown } = asked();
  const { id } = put();
  run({ action: 'open', ref: id }, user);
  answer(id);
  report(id, 'done');
  answer(id, 'B');
  expect(shown()).toEqual([[id, false]]);
});

test('a window that the user closed comes back only when the decision asks again', () => {
  const { put, answer, report, run, shown } = asked();
  const { id } = put();
  run({ action: 'close', item: 1 }, user);
  // Neither another topic nor the answer asks anything new.
  put({ topic: 'Kitchen' });
  answer(id);
  expect(shown()).toEqual([]);
  report(id, 'rejected', { text: 'Out of stock' });
  expect(shown()).toEqual([[id, false]]);
  run({ action: 'close', item: 1 }, user);
  put({ question: 'Which floor tiles?' });
  expect(shown()).toEqual([[id, false]]);
});

test('the decisions of a series are one item until the last of them is finished', () => {
  const { put, answer, report, items } = asked();
  const series = { key: 'mails', edition: '1', title: 'Mails' };
  const first = put({ key: 'a', series }).id;
  const second = put({ key: 'b', question: 'Send the second?', series }).id;
  expect(items()).toMatchObject([{ ref: 'mails#1', kind: 'series', title: 'Mails', number: 1 }]);
  answer(first);
  report(first, 'done');
  expect(items()).toHaveLength(1);
  report(second, 'closed', { reason: 'withdrawn' });
  expect(items()).toEqual([]);
});

test('each edition of a series is its own item and leaves on its own', () => {
  const { put, answer, report, shown } = asked();
  const edition = (day: string) => ({ key: 'mails', edition: day, title: 'Mails' });
  put({ key: 'a', series: edition('Monday') });
  const later = put({ key: 'b', question: 'Send today?', series: edition('Tuesday') }).id;
  expect(shown()).toEqual([
    ['mails#Monday', false],
    ['mails#Tuesday', false],
  ]);
  answer(later);
  report(later, 'done');
  expect(shown()).toEqual([['mails#Monday', false]]);
});

test('a decision that moves out of its series leaves the series behind', () => {
  const { put, shown } = asked();
  const { id } = put({ series: { key: 'mails', edition: '1', title: 'Mails' } });
  put();
  expect(shown()).toEqual([[id, false]]);
});

/** An order goes from the user to a name, through the log of the decisions, and back as a report. */
import { expect, test } from 'bun:test';
import type { DecisionEntry } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';

const folder = '/project';
const bridge = 'bridge';
const other = 'other';

/** A canvas with one text, and the reader and recipient lists of two credentials. */
function home() {
  const made = canvas();
  const { store } = made;
  const { decisions, canvas: board } = store.workspace;
  const item = made.open().number!;
  const send = (to: string, by = user) =>
    board.run(folder, by, {
      action: 'send',
      items: [item],
      to,
      text: 'The heading is too small',
    });
  const log = (principal: string, after = 0, reply_to?: string) =>
    decisions.entries(folder, { after, ...(reply_to && { reply_to }) }, { principal });
  const report = (
    principal: string,
    entry: DecisionEntry,
    kind: 'confirmed' | 'done' | 'failed',
    extra: object = {},
  ) =>
    decisions.orders.report(
      folder,
      entry.id!,
      { kind, entry: entry.seq, revision: 1, ...extra },
      principal,
    );
  const listed = () => board.run(folder, user, { action: 'list' });
  const lists = (principal: string, ...names: string[]) =>
    decisions.orders.setRecipients(
      folder,
      principal,
      names.map((name) => ({ name })),
    );
  const sent = () => listed().items.find((one) => one.number === item)!.sent;
  return { ...made, decisions, board, item, send, log, report, listed, lists, sent };
}

test('an order reaches the credential that lists the name, with the exact words', () => {
  const { send, log, lists, sent } = home();
  lists(bridge, 'website-main');
  const { order } = send('website-main');
  expect(order).toMatchObject({ to: 'website-main', by: 'user', state: 'sent' });
  expect(order).not.toHaveProperty('hint');
  expect(sent()).toMatchObject({ order: order!.id, to: 'website-main', state: 'sent' });
  expect(log(other).entries).toEqual([]);
  const { entries, after } = log(bridge);
  expect(entries).toMatchObject([
    {
      kind: 'order',
      id: order!.id,
      key: order!.id,
      revision: 1,
      by: 'user',
      to: 'website-main',
      text: 'The heading is too small',
      items: [{ number: 1, kind: 'artifact', title: 'Text 1' }],
    },
  ]);
  expect(entries[0]).not.toHaveProperty('principals');
  expect(entries[0]).not.toHaveProperty('decision_id');
  expect(sent()!.state).toBe('picked_up');
  expect(log(bridge, after).entries).toEqual([]);
});

test('only a confirmation means that it arrived, and a result may follow', () => {
  const { send, log, report, lists, sent } = home();
  lists(bridge, 'website-main');
  send('website-main');
  const entry = log(bridge).entries[0]!;
  expect(report(bridge, entry, 'confirmed').state).toBe('arrived');
  expect(report(bridge, entry, 'confirmed').state).toBe('arrived');
  expect(report(bridge, entry, 'done', { text: 'Done in the new draft' })).toMatchObject({
    state: 'done',
    note: 'Done in the new draft',
  });
  expect(sent()).toMatchObject({ state: 'done', note: 'Done in the new draft' });
  expect(() => report(bridge, entry, 'failed')).toThrow('does not fit');
  expect(log(bridge, entry.seq).entries.map(({ kind }) => kind)).toEqual(['confirmed', 'done']);
});

test('a report needs the recipient, the seq of the order and a kind that fits an order', () => {
  const { send, log, report, lists, decisions } = home();
  lists(bridge, 'website-main');
  send('website-main');
  const entry = log(bridge).entries[0]!;
  expect(() => report(other, entry, 'confirmed')).toThrow('Order not found');
  expect(() => report(bridge, { ...entry, seq: entry.seq + 1 }, 'confirmed')).toThrow(
    'Name the seq of the order',
  );
  expect(() =>
    decisions.orders.report(
      folder,
      entry.id!,
      { kind: 'reply', entry: entry.seq, revision: 1 },
      bridge,
    ),
  ).toThrow('An order takes confirmed, done or failed');
  const retried = { request_id: 'once' };
  expect(report(bridge, entry, 'failed', retried).state).toBe('failed');
  expect(report(bridge, entry, 'failed', retried).state).toBe('failed');
});

test('an unknown name gets a hint and the order waits until someone reports it', () => {
  const { send, log, lists, sent } = home();
  const first = send('website-main');
  expect(first.order!.hint).toContain('website-main');
  expect(log(bridge).entries).toEqual([]);
  // The recipient has read past other entries, and still gets it once it reports the name.
  lists(other, 'notes-main');
  send('notes-main');
  const cursor = log(other).after;
  lists(other, 'notes-main', 'website-main');
  expect(log(other, cursor).entries).toMatchObject([{ id: first.order!.id, to: 'website-main' }]);
  expect(sent()!.state).toBe('picked_up');
  lists(other, 'website-main');
  expect(log(other, log(other).after).entries).toEqual([]);
});

test('a name that moves to another credential takes its waiting order with it', () => {
  const { send, log, lists, decisions, store } = home();
  const upload = `upl_${'1'.padStart(26, '0')}` as const;
  const file = {
    name: 'a.png',
    mediaType: 'image/png',
    size: 1,
    principal: 'user',
    sender: 'user',
  };
  store.workspace.followBasisFiles((id) => (id === upload ? file : undefined));
  const reads = () => decisions.orders.grants(folder, bridge, { id: upload, owner: 'user' });
  lists(bridge, 'website-main');
  send('website-main');
  const held = store.workspace.canvas.run(folder, user, { action: 'open', ref: upload }).items[0]!;
  store.workspace.canvas.run(folder, user, {
    action: 'send',
    items: [held.number!],
    to: 'website-main',
    text: 'x',
  });
  expect(reads()).toBe(true);
  lists(bridge);
  expect(reads()).toBe(false);
  expect(log(bridge).entries).toEqual([]);
  lists(other, 'website-main');
  expect(log(other).entries).toHaveLength(2);
  lists(bridge, 'website-main');
  expect(log(bridge).entries).toEqual([]);
});

test('a sender that calls itself user gives no order of the user', () => {
  const { board, item } = home();
  const { order } = board.run(
    folder,
    { principal: other, user: false },
    { action: 'send', items: [item], to: 'website-main', text: 'x', sender: 'User' },
  );
  expect(order!.by).toBe('sender "User"');
});

test('a series takes the wording of its questions along', () => {
  const { board, decisions, log, lists } = home();
  lists(bridge, 'website-main');
  for (const key of ['first', 'second'])
    decisions.put(
      folder,
      { key, question: `The ${key} one?`, series: { key: 'site', edition: '1', title: 'Site' } },
      { principal: other, name: other },
    );
  const [series] = board.run(folder, user, { action: 'open', ref: 'site#1' }).items;
  board.run(folder, user, {
    action: 'send',
    items: [series!.number!],
    to: 'website-main',
    text: 'Both',
  });
  expect(log(bridge).entries[0]!.items).toMatchObject([
    { ref: 'site#1', text: 'The first one?\nThe second one?' },
  ]);
});

test('without a list the sender that answers to the name gets it, also when it arrives later', () => {
  const { send, log, decisions } = home();
  const ask = (reply_to: string) =>
    decisions.put(
      folder,
      { key: reply_to, question: 'Which one?', sender: 'Website', reply_to },
      { principal: bridge, name: bridge },
    );
  send('shop-main');
  ask('website-main');
  send('website-main');
  send('Website');
  expect(log(bridge).entries.map(({ to }) => to)).toEqual(['website-main', 'Website']);
  expect(log(bridge, 0, 'website-main').entries.map(({ to }) => to)).toEqual(['website-main']);
  const cursor = log(bridge).after;
  ask('shop-main');
  expect(log(bridge, cursor).entries.map(({ to }) => to)).toEqual(['shop-main']);
});

test('a listed name goes before a sender that answers to it', () => {
  const { send, log, lists, decisions } = home();
  decisions.put(
    folder,
    { key: 'a', question: 'Which one?', sender: 'website-main' },
    { principal: other, name: other },
  );
  lists(bridge, 'website-main');
  send('website-main');
  expect(log(other).entries.filter(({ kind }) => kind === 'order')).toEqual([]);
  expect(log(bridge).entries).toHaveLength(1);
});

test('an order can be taken back until the recipient has fetched it', () => {
  const { send, log, lists, board, sent } = home();
  lists(bridge, 'website-main');
  const withdraw = (order: string, by = user) =>
    board.run(folder, by, { action: 'withdraw', order: order as never });
  const first = send('website-main').order!;
  expect(() => withdraw(first.id, { principal: other, user: false })).toThrow('Order not found');
  expect(withdraw(first.id).order!.state).toBe('withdrawn');
  expect(withdraw(first.id).order!.state).toBe('withdrawn');
  expect(log(bridge).entries).toEqual([]);
  expect(sent()).toBeUndefined();
  const second = send('website-main').order!;
  log(bridge);
  expect(() => withdraw(second.id)).toThrow('already has the order');
});

test('an order of a sender is marked as its own, and the sender reads what became of it', () => {
  const { send, log, report, lists, board } = home();
  lists(bridge, 'website-main');
  const giver = { principal: other, user: false };
  const { order } = send('website-main', giver);
  expect(order!.by).toBe(other);
  const entry = log(bridge).entries[0]!;
  report(bridge, entry, 'done');
  expect(log(other).entries.map(({ kind, id }) => [kind, id])).toEqual([['done', order!.id]]);
  const again = send('website-main', giver).order!;
  expect(board.run(folder, giver, { action: 'withdraw', order: again.id }).order!.state).toBe(
    'withdrawn',
  );
});

test('send needs a thing, a name and words, and a fixed window is no thing', () => {
  const { board, item } = home();
  const run = (command: object) => () =>
    board.run(folder, user, { action: 'send', ...command } as never);
  expect(run({ items: [item], to: 'website-main' })).toThrow('send needs to and text');
  expect(run({ items: [item], to: ' ', text: 'x' })).toThrow('send needs to');
  expect(run({ to: 'website-main', text: 'x' })).toThrow('send needs item');
  board.run(folder, user, { action: 'open', ref: 'inbox' });
  expect(run({ item: 'inbox', to: 'website-main', text: 'x' })).toThrow('cannot be sent');
  expect(() => board.run(folder, user, { action: 'withdraw' })).toThrow('withdraw needs order');
});

test('the list names every recipient once, listed ones by area, then other senders', () => {
  const { decisions, listed } = home();
  decisions.put(
    folder,
    { key: 'a', question: 'Which one?', sender: 'Desk', reply_to: 'desk-main' },
    { principal: other, name: other },
  );
  decisions.orders.setRecipients(folder, bridge, [
    { name: 'website-main', area: 'Business', label: 'Website' },
    { name: 'home', area: 'Private' },
    { name: 'loose' },
  ]);
  expect(listed().recipients).toEqual([
    { name: 'website-main', area: 'Business', label: 'Website' },
    { name: 'home', area: 'Private' },
    { name: 'loose' },
    { name: 'desk-main' },
  ]);
  expect(decisions.orders.recipients(folder, bridge)).toHaveLength(3);
});

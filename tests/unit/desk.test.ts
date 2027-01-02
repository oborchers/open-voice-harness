/** Decisions and sheets as a call reaches them: what waits, what shows and what counts as an answer. */
import { expect, test } from 'bun:test';
import type { CanvasPresent, DecisionPut, FolderEvent } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';
import { lists, walk } from '../../apps/web/ui/canvas/model';

const author = { principal: 'planner', name: 'planner' };
const folder = '/project';
const choice: DecisionPut = {
  key: 'stand',
  question: 'Do we book the stand?',
  area: 'Business',
  topic: 'Trade fair',
  recommendation: 'Yes, book it: it costs less than last year.',
  options: [
    { id: 'book', label: 'Book it' },
    { id: 'skip', label: 'Skip it' },
  ],
};
const approval: DecisionPut = {
  key: 'mail',
  question: 'Send the invitation?',
  options: [
    { id: 'send', label: 'Send it', approves: true },
    { id: 'no', label: 'Do not send' },
  ],
  approval: { action: 'send this mail', recipients: ['list@example.org'], text: 'Come by.' },
};

interface Spoken {
  replied?: boolean;
  number?: number;
  id?: string;
  question?: string;
  how_to_approve?: string;
}
interface Reply {
  open?: number;
  only?: string;
  first?: Spoken;
  next?: Spoken | null;
  then?: Spoken[];
  sent?: { state: string; say_in_their_language: string };
  not_sent?: string;
  decision?: Spoken;
  decisions?: { open: number; next: Spoken; open_by_area: Record<string, number> };
  unshown?: { question: string; tell_the_caller: string };
  sheets?: Spoken[] | { open: number };
  waiting_elsewhere?: string[];
  due_elsewhere?: Spoken[];
  finished?: string;
  text?: string;
  seen?: number;
}

function call() {
  const made = canvas();
  let on = true;
  made.store.workspace.followPreview(() => on);
  const { desk, decisions, documents } = made.store.workspace;
  const presented: CanvasPresent[] = [];
  made.store.workspace.subscribe((event: FolderEvent) => {
    if (event.type === 'canvas.present') presented.push(event.data as unknown as CanvasPresent);
  });
  let requests = 0;
  const put = (content: Partial<DecisionPut> = {}) =>
    decisions.put(folder, { ...choice, ...content }, author).decision;
  return {
    ...made,
    desk,
    decisions,
    documents,
    presented,
    put,
    off: () => void (on = false),
    brief: () => desk.brief(folder) as Reply,
    list: (name?: string) => desk.list(folder, name) as Reply,
    read: (id: string) => desk.read(folder, id) as Reply & Spoken,
    answer: (id: string, input: object = {}) =>
      desk.answer(folder, id, { request_id: `voice-${++requests}`, ...input }) as Reply,
  };
}

test('the state holds the most urgent decision whole and counts the others', () => {
  const { put, brief } = call();
  put({ key: 'later', question: 'Later one?', area: 'Private' });
  const context = 'Power is included. '.repeat(100);
  put({ key: 'due', question: 'Due one?', context, deadline: '2027-03-01T00:00:00.000Z' });
  const { decisions } = brief();
  expect(decisions).toMatchObject({
    open: 2,
    open_by_area: { Business: 1, Private: 1 },
    next: {
      number: 2,
      question: 'Due one?',
      options: [
        { id: 'book', label: 'Book it' },
        { id: 'skip', label: 'Skip it' },
      ],
      recommendation: choice.recommendation!,
      deadline: '2027-03-01T00:00:00.000Z',
    },
  });
  expect((decisions!.next as { context?: string }).context).toContain('(cut here');
  expect(JSON.stringify(brief())).not.toContain('Later one?');
  expect(JSON.stringify(brief())).not.toContain('dec_');
});

test('the top decision names the sheet that it rests on', () => {
  const { put, brief, documents } = call();
  const { document } = documents.put(folder, { text: 'Figures', basis: true }, author);
  put({ refs: [document.id] });
  expect(brief().decisions!.next).toMatchObject({ refs: [document.id] });
});

test('a number from the state means the member that waits, not one put off before', () => {
  const { put, brief, answer, decisions } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  const first = put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  const parked = { revision: 1, kind: 'later' as const, request_id: 'app' };
  decisions.answer(folder, first.id, parked, 'hand');
  expect(brief().decisions!.next.question).toBe(second.content.question);
  answer('1', { option_ids: ['skip'] });
  expect(decisions.get(folder, second.id).state).toBe('answered');
});

test('the state moves the number of a series on, without counting an approval as shown', () => {
  const { put, list, brief, answer, decisions } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  const first = put({ key: 'one', series });
  const second = put({ ...approval, series });
  list();
  // The user puts the first one off on the screen: the state now names the second.
  decisions.answer(folder, first.id, { revision: 1, kind: 'later', request_id: 'app' }, 'hand');
  expect(brief().decisions!.next.question).toBe(approval.question);
  expect(answer('1', { option_ids: ['send'] }).not_sent).toContain('not shown');
  expect(decisions.get(folder, second.id).state).toBe('open');
  expect(decisions.get(folder, first.id).answer).toMatchObject({ kind: 'later' });
});

test('a list keeps the ID of each decision that shares its number', () => {
  const { put, list, read } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  put({ key: 'alone', question: 'Alone?' });
  const [shared, single] = list().then!;
  expect(shared).toMatchObject({ id: second.id, number: 1 });
  expect(single).toMatchObject({ question: 'Alone?' });
  expect(single).not.toHaveProperty('id');
  expect(read(shared!.id!)).toMatchObject({ question: 'And the second?' });
});

test('a decision whose card was closed goes to the model under its ID', () => {
  const { put, brief, answer, store } = call();
  const { id, number } = put();
  // The user closes the card: arranging answers nothing.
  store.workspace.canvas.run(folder, user, { action: 'close', item: number! });
  expect(brief().decisions!.next).toMatchObject({ id });
  expect(answer(id, { option_ids: ['book'] }).sent).toMatchObject({ state: 'answered' });
});

test('with the preview off or nothing waiting the state says nothing', () => {
  const { put, brief, off } = call();
  expect(brief()).toEqual({});
  put();
  off();
  expect(brief()).toEqual({});
});

test('listing shows the first on screen, and an answer shows the next', () => {
  const { put, list, answer, presented, decisions } = call();
  const first = put();
  const second = put({ key: 'hotel', question: 'Which hotel?' });
  expect(list().first).toMatchObject({ number: 1, question: choice.question });
  expect(presented.at(-1)).toMatchObject({
    action: 'focus',
    screen: 'call',
    ref: first.id,
    reason: 'discussed',
  });
  const reply = answer('1', { option_ids: ['book'], text: 'yes, but only two nights' });
  expect(reply).toMatchObject({ sent: { state: 'answered' }, open: 1, next: { number: 2 } });
  expect(presented.at(-1)).toMatchObject({ ref: second.id });
  expect(decisions.get(folder, first.id).answer).toMatchObject({
    channel: 'voice',
    option_ids: ['book'],
    text: 'yes, but only two nights',
  });
  expect(answer(second.id, { option_ids: ['skip'] })).toMatchObject({ open: 0, next: null });
});

test('a decision not yet shown is answered by its number, said back and can be changed', () => {
  const { put, answer, decisions } = call();
  const { id } = put();
  const reply = answer('1', { option_ids: ['book'], text: 'yes, book it' });
  expect(reply.unshown).toMatchObject({
    question: choice.question,
    stored_answer: { kind: 'answer', options: ['Book it'], words: 'yes, book it' },
  });
  expect(reply.unshown!.tell_the_caller).toContain('correct');
  expect(answer('1', { option_ids: ['skip'] }).sent).toMatchObject({ state: 'answered' });
  expect(decisions.get(folder, id).answer).toMatchObject({ option_ids: ['skip'] });
});

test('an answer in words alone is said back without options, and a long recap stays short', () => {
  const { put, answer } = call();
  put({
    key: 'open',
    question: `Which ${'very '.repeat(100)}colour?`,
    options: undefined as never,
  });
  const reply = answer('1', { text: 'Green.' });
  expect(reply.unshown!.question).toHaveLength(300);
  expect(reply.unshown).toMatchObject({ stored_answer: { kind: 'answer', words: 'Green.' } });
  expect(reply.unshown!['stored_answer' as 'question']).not.toHaveProperty('options');
});

test('a question that the sender answered comes back marked as replied', () => {
  const { put, read, answer, brief, decisions } = call();
  const { id, number } = put();
  read(id);
  answer(id, { kind: 'question', text: 'Is power included?' });
  const { answer: entry, revision } = decisions.get(folder, id, author);
  const report = { kind: 'reply' as const, entry: entry!.seq, revision, text: 'Yes.' };
  decisions.report(folder, id, report, author);
  expect(brief().decisions!.next).toMatchObject({ number, replied: true });
});

test('a question that changed since it was shown is not answered', () => {
  const { put, read, answer, decisions } = call();
  const { id } = put();
  expect(read(id).question).toBe(choice.question);
  put({ question: 'Do we book the larger stand?' });
  expect(answer(id, { option_ids: ['book'] }).not_sent).toContain('has changed');
  expect(decisions.get(folder, id).state).toBe('open');
  // Refused, it was shown anew, so the next answer stands.
  expect(answer(id, { option_ids: ['book'] })).not.toHaveProperty('unshown');
});

test('an approval that was not shown is shown first and takes no yes', () => {
  const { put, answer, decisions, presented } = call();
  const { id } = put(approval);
  const refused = answer('1', { option_ids: ['send'] });
  expect(refused.not_sent).toContain('approval was not shown');
  expect(presented.at(-1)).toMatchObject({ ref: id });
  expect(decisions.get(folder, id).state).toBe('open');
  expect(answer('1', { option_ids: ['send'] }).sent).toMatchObject({ state: 'answered' });
});

test('an approval that no screen showed is read aloud first', () => {
  const { put, list, answer, read, decisions } = call();
  const plain = put();
  const mail = put(approval);
  list();
  expect(answer(plain.id, { option_ids: ['book'] }).next?.how_to_approve).toContain(
    'Read the whole approval aloud',
  );
  expect(answer(mail.id, { option_ids: ['send'] }).sent).toMatchObject({ state: 'answered' });
  expect(decisions.get(folder, mail.id).answer).toMatchObject({
    shown_by: 'read_aloud',
    shown_revision: 1,
  });
  expect(read(mail.id).how_to_approve).toContain('Read the whole approval aloud');
});

test('a version that is open on a visible page needs no reading aloud', () => {
  const { put, read, answer, desk, decisions } = call();
  const { id } = put(approval);
  desk.shown(folder, id, { revision: 1, visible: true });
  expect(read(id).how_to_approve).toContain('open on the user');
  desk.shown(folder, id, { revision: 1, visible: false });
  expect(read(id).how_to_approve).toContain('Read the whole approval aloud');
  desk.shown(folder, id, { revision: 1, visible: true });
  answer(id, { option_ids: ['send'] });
  expect(decisions.get(folder, id).answer).toMatchObject({ shown_by: 'screen' });
  // A submitted approval is final: nothing takes it back by voice.
  expect(answer(id, { option_ids: ['no'] }).not_sent).toContain('cannot be changed');
});

test('a name narrows what comes until all lifts it', () => {
  const { put, list, brief, answer, now } = call();
  const business = put({ deadline: new Date(now()).toISOString() });
  put({ key: 'roof', question: 'Which roofer?', area: 'Private', topic: 'House' });
  expect(list('Private')).toMatchObject({ only: 'Private', open: 1 });
  expect(brief().decisions).toMatchObject({ open: 1 });
  expect(list('Garden')).toMatchObject({
    unknown: 'Garden',
    waiting_elsewhere: ['Business', 'Trade fair', 'Private', 'House'],
  });
  list('Business');
  list('Private');
  const done = answer(String(list().first!.number), { option_ids: ['book'] });
  expect(done).toMatchObject({
    open: 0,
    finished: 'Private',
    due_elsewhere: [{ number: business.number! }],
  });
  expect(list('all')).toMatchObject({ open: 1 });
});

test('a shared number answers the one that was shown, not one put off before', () => {
  const { put, list, answer, decisions } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  const first = put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  list();
  expect(answer('1', { kind: 'later' }).next).toMatchObject({
    question: 'And the second?',
    number: 1,
  });
  answer('1', { option_ids: ['skip'] });
  expect(decisions.get(folder, second.id).answer).toMatchObject({ option_ids: ['skip'] });
  expect(decisions.get(folder, first.id).state).toBe('open');
});

test('an approval of content that changed since it was shown asks again', () => {
  const { put, read, answer, text, store, session, decisions } = call();
  const art = text('Draft');
  const { id } = put({ ...approval, refs: [art] });
  read(id);
  const made = store.artifacts.get(session().id, art)!;
  store.artifacts.change(made, { revision: 1, text: 'Other' }, { kind: 'user' });
  expect(answer(id, { option_ids: ['send'] }).not_sent).toContain('changed');
  expect(decisions.get(folder, id).state).toBe('open');
});

test('a scope holds also when its last one is gone, and covers the sheets', () => {
  const { put, list, answer, brief, documents } = call();
  put({ area: 'Private', topic: 'House' });
  put({ key: 'work', area: 'Business' });
  documents.put(folder, { text: 'Work sheet', area: 'Business' }, author);
  answer(String(list('Private').first!.number), { option_ids: ['book'] });
  expect(list('Private')).toMatchObject({ only: 'Private', open: 0, sheets: [] });
  expect(brief().decisions).toMatchObject({ open: 0, only: 'Private' });
});

test('what waits beyond the first page of the store still counts', () => {
  const { put, list, desk } = call();
  put({ key: 'oldest', question: 'Oldest?', deadline: '2026-01-01T00:00:00.000Z' });
  for (let index = 0; index < 120; index++) put({ key: `more-${index}` });
  expect(list()).toMatchObject({ open: 121, first: { question: 'Oldest?' }, nextOffset: 21 });
  const rest = desk.list(folder, undefined, 21) as Reply & { nextOffset: number };
  expect(rest.first).toBeUndefined();
  expect(rest.nextOffset).toBe(41);
});

test('a question back, later and words go to the sender', () => {
  const { put, brief, read, answer, decisions } = call();
  const asked = put();
  const parked = put({ key: 'parked' });
  read(asked.id);
  read(parked.id);
  answer(asked.id, { kind: 'question', text: 'Is power included?' });
  expect(decisions.get(folder, asked.id).state).toBe('clarifying');
  answer(parked.id, { kind: 'later', until: '2099-01-01T09:00:00+01:00' });
  expect(decisions.get(folder, parked.id)).toMatchObject({
    state: 'open',
    snoozed_until: '2099-01-01T08:00:00.000Z',
  });
  expect(brief().decisions).toBeUndefined();
});

test('a repeated call answers once', () => {
  const { put, read, desk, decisions } = call();
  const { id } = put();
  read(id);
  const reply = { request_id: 'same', option_ids: ['book'] };
  desk.answer(folder, id, reply);
  desk.answer(folder, id, reply);
  expect(decisions.entries(folder, {}, {}).entries).toHaveLength(1);
});

test('the decisions of a series share a number, which names the one that waits', () => {
  const { put, read, answer } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  const first = put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  read(first.id);
  answer(first.id, { option_ids: ['book'] });
  expect(read('1')).toMatchObject({ question: second.content.question, number: 1 });
});

test('a sheet is read by number and marked seen', () => {
  const { documents, read, answer, brief, presented } = call();
  const { document } = documents.put(folder, { text: '# Morning\n\nQuiet day.' }, author);
  expect(brief().sheets).toMatchObject({ open: 1 });
  expect(read(String(document.number)).text).toContain('Quiet day.');
  expect(presented.at(-1)).toMatchObject({ ref: document.id });
  expect(answer(document.id)).toEqual({ seen: document.number! });
  expect(brief()).toEqual({});
});

test('a deadline comes first, fields are filled and a bad time is refused', () => {
  const { put, list, read, answer, decisions } = call();
  put({ key: 'none', question: 'No deadline?' });
  put({ key: 'late', question: 'Later?', deadline: '2031-01-01T00:00:00.000Z' });
  const form = put({
    key: 'form',
    question: 'How many?',
    fields: [{ id: 'count', label: 'Count' }],
    deadline: '2030-01-01T00:00:00.000Z',
  });
  expect(list().first).toMatchObject({ question: 'How many?' });
  read(form.id);
  expect(() => answer(form.id, { kind: 'later', until: 'soon' })).toThrow('until');
  answer(form.id, { values: { count: '3' } });
  expect(decisions.get(folder, form.id).answer).toMatchObject({ values: { count: '3' } });
});

test('a number without an item and a broken ID name nothing', () => {
  const { read } = call();
  expect(() => read('99')).toThrow('No decision or sheet 99');
  expect(() => read('doc_00000000000000000000000001')).toThrow('No decision or sheet');
});

test('a page that stops saying so shows nothing any more', () => {
  const { put, desk, wait } = call();
  const { id } = put(approval);
  desk.shown(folder, id, { revision: 1, visible: true });
  wait(30_000);
  expect(desk.onScreen(folder, id)).toBe(true);
  wait(30_000);
  expect(desk.onScreen(folder, id)).toBe(false);
});

test('a card on a visible page counts as shown, also for an approval named from the state', () => {
  const { put, brief, desk, answer, decisions } = call();
  const files = [{ name: 'plan.pdf', sha256: 'a'.repeat(64) }];
  const mail = put({ ...approval, approval: { ...approval.approval!, attachments: files } });
  expect(brief().decisions!.next).toMatchObject({
    approval: {
      action: 'send this mail',
      recipients: ['list@example.org'],
      attachments: ['plan.pdf'],
    },
  });
  desk.shown(folder, mail.id, { revision: 1, visible: true });
  // No status call before: the card is what showed it.
  const reply = answer(mail.id, { option_ids: ['send'] });
  expect(reply.sent).toMatchObject({ state: 'answered' });
  expect(reply.unshown).toBeUndefined();
  expect(decisions.get(folder, mail.id).answer).toMatchObject({ shown_by: 'screen' });
});

test('an approval whose named text changed since the card showed it takes no yes', () => {
  const { put, answer, desk, text, store, session } = call();
  const art = text('Draft');
  const { id } = put({ ...approval, refs: [art] });
  desk.shown(folder, id, { revision: 1, visible: true });
  const made = store.artifacts.get(session().id, art)!;
  store.artifacts.change(made, { revision: 1, text: 'Other' }, { kind: 'user' });
  expect(answer(id, { option_ids: ['send'] }).not_sent).toContain('not shown');
});

test('a number means the member of a series whose card is visible', () => {
  const { put, desk, answer, decisions } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  desk.shown(folder, second.id, { revision: 1, visible: true });
  answer('1', { option_ids: ['skip'] });
  expect(decisions.get(folder, second.id).state).toBe('answered');
});

test('a member of a series that the user paged to takes the answer by its number', () => {
  const { put, list, desk, answer, decisions } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  const first = put({ key: 'one', series });
  const second = put({ key: 'two', question: 'And the second?', series });
  // The voice spoke about the first, then the user pressed Next.
  list();
  desk.shown(folder, first.id, { revision: 1, visible: true });
  desk.shown(folder, first.id, { revision: 1, visible: false });
  desk.shown(folder, second.id, { revision: 1, visible: true });
  answer('1', { option_ids: ['skip'] });
  expect(decisions.get(folder, second.id).state).toBe('answered');
  expect(decisions.get(folder, first.id).state).toBe('open');
});

test('a new version that the user has open takes the answer, although the call read the old one', () => {
  const { put, read, desk, answer, decisions } = call();
  const { id } = put(approval);
  read(id);
  put({ ...approval, approval: { ...approval.approval!, text: 'Come by on Friday.' } });
  desk.shown(folder, id, { revision: 2, visible: true });
  expect(answer(id, { option_ids: ['send'] }).not_sent).toBeUndefined();
  expect(decisions.get(folder, id).answer).toMatchObject({ shown_by: 'screen', revision: 2 });
});

test('an answer is passed on, not carried out, and the screen comes to the last one', () => {
  const { put, answer, presented } = call();
  const { id } = put();
  const reply = answer(id, { option_ids: ['book'] });
  expect(reply.sent!.say_in_their_language).toBe(
    'Passed on to planner, who reports when it is done.',
  );
  expect(presented.at(-1)).toMatchObject({ ref: id });
  const asked = put({ key: 'two' });
  expect(answer(asked.id, { kind: 'later' }).sent!.say_in_their_language).toContain('Put off');
});

test('the state and the cards of the screen have the same order', () => {
  const { put, brief, list, read, answer, decisions, now } = call();
  const series = { key: 'plan', edition: '1', title: 'Plan' };
  put({ key: 'a', question: 'a' });
  put({ key: 'b', question: 'b', series: { ...series, position: 2 } });
  put({ key: 'c', question: 'c', deadline: '2031-01-01T00:00:00.000Z' });
  put({ key: 'd', question: 'd', series: { ...series, position: 1 } });
  put({ key: 'e', question: 'e', deadline: '2030-01-01T00:00:00.000Z' });
  // Put off without a time: neither the screen nor the voice names it.
  const parked = put({ key: 'f', question: 'f' });
  read(parked.id);
  answer(parked.id, { kind: 'later' });
  const screen = walk(lists(decisions.list(folder).decisions, now())).map(
    (id) => decisions.get(folder, id).content.question,
  );
  expect(screen).toEqual(['e', 'c', 'a', 'd', 'b']);
  expect(brief().decisions!.next.question).toBe(screen[0]);
  const { first, then } = list();
  expect([first!, ...(then ?? [])].map(({ question }) => question)).toEqual(screen);
});

test('long texts are cut in the state and paged in a sheet', () => {
  const { put, brief, documents, desk } = call();
  put({ question: `${'Long '.repeat(100)}?`, recommendation: 'Because '.repeat(100) });
  const line = brief().decisions!.next;
  expect(line.question).toHaveLength(300);
  const { document } = documents.put(folder, { text: 'x'.repeat(20_000) }, author);
  expect(desk.read(folder, document.id)).toMatchObject({ total: 20_000, nextOffset: 16_000 });
  expect(desk.read(folder, document.id, 16_000)).toMatchObject({ nextOffset: null });
});

test('the screen follows the part that the call stays with, and hears of an open version', () => {
  const { put, list, desk, presented } = call();
  const { id } = put({ area: 'Private' });
  const heard: string[] = [];
  const stop = desk.onShown((shown) => heard.push(shown));
  list('Private');
  expect(presented.at(-1)).toMatchObject({ only: 'Private', ref: id });
  expect(desk.onScreen(folder, id)).toBe(false);
  desk.shown(folder, id, { revision: 1, visible: true });
  expect(desk.onScreen(folder, id)).toBe(true);
  stop();
  desk.shown(folder, id, { revision: 1, visible: true });
  expect(heard).toEqual([id]);
});

test('a sheet that is only a basis is read for its question and never counted', () => {
  const { put, documents, brief, list, read, answer, presented } = call();
  const { document } = documents.put(
    folder,
    { text: 'Stand plan: hall four.', basis: true },
    author,
  );
  put({ refs: [document.id] });
  expect(brief().sheets).toBeUndefined();
  expect(list()).toMatchObject({ sheets: [] });
  const before = presented.length;
  expect(read(document.id).text).toContain('hall four');
  expect(presented).toHaveLength(before);
  expect(() => answer(document.id)).toThrow('rests on');
});

test('a number that names no decision is refused', () => {
  const { run, text, read } = call();
  run({ action: 'open', ref: text() }, user);
  expect(() => read('1')).toThrow('No decision or sheet 1');
  expect(() => read('dec_00000000000000000000000001')).toThrow('No decision or sheet');
});

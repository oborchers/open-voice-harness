import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { Artifact, FolderEvent } from '@ovh/core/contracts';
import { decision, decisionId } from './web-canvas-fixtures';
import { conversationId, fakes, permission, record, session, task } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
async function close() {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  unmount = () => {};
  document.body.innerHTML = '';
}
afterEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  await close();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(() => Bun.sleep(1));
}
async function render(value: Fakes) {
  await close();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
function app(decisions = [decision(1), decision(2)], phone = true) {
  const value = fakes(phone ? ['(max-width: 760px)'] : []);
  value.canvasPreview = true;
  value.decisions = decisions;
  return value;
}
const text = () => document.body.textContent ?? '';
const label = (element: Element) =>
  element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
const buttons = () => [...document.querySelectorAll('button')];
/** The button with this name, or whose text starts with it. */
function button(name: string): HTMLButtonElement {
  const found =
    buttons().find((one) => label(one) === name) ??
    buttons().find((one) => label(one).startsWith(name));
  if (!found) throw new Error(`No button ${name} in ${text()}`);
  return found;
}
const has = (name: string) => buttons().some((one) => label(one) === name);
async function click(name: string | HTMLElement) {
  const control = typeof name === 'string' ? button(name) : name;
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  await settle();
}
const field = (name: string) =>
  document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${name}"]`);
async function write(element: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
    set.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}
async function changed(value: Fakes, seq: number) {
  await act(async () => {
    const event = { type: 'decision.changed', seq, folder: '/work/inventory' };
    value.events().event(event as unknown as FolderEvent);
    await Promise.resolve();
  });
  await settle();
}
const title = () => document.querySelector('h2[tabindex]')?.textContent;
/** The counter of the card is the way to the full list. */
const openList = () => click(buttons().find((one) => / left/.test(label(one)))!);
async function openFromList(name: string) {
  await openList();
  await click(name);
}
const undo = () => button('Undo');
const counter = () => buttons().find((one) => / left/.test(label(one)))!.textContent;
const pressed = (name: string) => button(name).getAttribute('aria-pressed');

test('a fresh start opens the canvas, and "New conversation" stays the start page', async () => {
  const value = app();
  await render(value);
  expect(value.env.route.path()).toBe('/canvas');
  expect(title()).toBe('Question 1?');
  expect(counter()).toBe('2 left');
  // The conversation underneath has no second input row or call bar.
  expect(field('Message')).toBeNull();

  await click('Conversations');
  expect(value.env.route.path()).toBe('/');
  expect(document.querySelectorAll('textarea')).toHaveLength(1);
  await click('Show conversations');
  await click('New conversation');
  expect(value.env.route.path()).toBe('/');
  await click('Show conversations');
  await click('Canvas');
  expect(value.env.route.path()).toBe('/canvas');
});

async function presented(value: Fakes, seq: number, ref: string, only?: string) {
  await act(async () => {
    const data = { action: 'focus', screen: 'call', ref, reason: 'discussed', only };
    const event = { type: 'canvas.present', seq, folder: '/work/inventory', data };
    value.events().event(event as unknown as FolderEvent);
    await Promise.resolve();
  });
  await settle();
}
/** An approval as a call shows it. */
const spoken = decision(2, {
  form: 'approval',
  approval: { action: 'send this mail', text: 'Come by.' },
});

test('the screen of a call follows what the call talks about, and no other screen does', async () => {
  const value = app([decision(1, { area: 'Business' }), spoken]);
  await render(value);
  await presented(value, 5, decisionId(2));
  expect(title()).toBe('Question 1?');

  await click('Conversations');
  await click('Show conversations');
  await click('Canvas');
  await click('Start call');
  await click('Conversations');
  await presented(value, 6, decisionId(2));
  expect(value.env.route.path()).toBe('/canvas');
  expect(title()).toBe('Question 2?');
  await presented(value, 7, decisionId(1), 'Business');
  expect(title()).toBe('Question 1?');
  expect(counter()).toBe('1 left in Business');
});

test('an approval on a visible card is reported, and no longer once it leaves', async () => {
  const value = app([spoken, decision(3)]);
  await render(value);
  expect(value.log).toContain(`shown ${decisionId(2)} 1 true`);
  await click('Conversations');
  expect(value.log).toContain(`shown ${decisionId(2)} 1 false`);
});

test('without the preview there is no canvas, and its address leads back', async () => {
  const value = app();
  value.canvasPreview = false;
  await render(value);
  expect(value.env.route.path()).toBe('/');
  await click('Show conversations');
  expect(has('Canvas')).toBe(false);

  value.env.route.go('/canvas');
  await render(value);
  expect(value.env.route.path()).toBe('/');
  expect(value.log).not.toContain('decisions');
});

test('answering one card brings the next, after the last nothing is waiting', async () => {
  const value = app();
  await render(value);
  expect(title()).toBe('Question 1?');
  await click('AFirst');
  expect(title()).toBe('Question 2?');
  expect(counter()).toBe('1 left');
  await click('BSecond');
  expect(title()).toBeUndefined();
  expect(text()).toContain('Nothing is waiting for you.');
  expect(
    value.answered.map(({ answer }) => [answer.kind, answer.option_ids, answer.revision]),
  ).toEqual([
    ['answer', ['A'], 1],
    ['answer', ['B'], 1],
  ]);
});

test('previous and next move without answering, and a note stays with its question', async () => {
  const value = app();
  await render(value);
  await write(field('Your words')!, 'but without the last line');
  await click('Next');
  expect(title()).toBe('Question 2?');
  expect(button('Next').disabled).toBe(true);
  await click('Previous');
  expect(field('Your words')!.value).toBe('but without the last line');
  await click('AFirst');
  expect(value.answered[0]!.answer.text).toBe('but without the last line');
});

test('a choice can also be answered in own words, without an option', async () => {
  const value = app();
  await render(value);
  expect(has('Send without an option')).toBe(false);
  expect(field('Your words')).not.toBeNull();
  await write(field('Your words')!, 'Neither, ask again in May');
  await click('Send without an option');
  expect(value.answered[0]!.answer).toMatchObject({ text: 'Neither, ask again in May' });
  expect(value.answered[0]!.answer.option_ids).toBeUndefined();
});

const drafts = ['art_00000000000000000000000001', 'art_00000000000000000000000002'];
const held = (id: string, title: string) =>
  ({
    id,
    sessionId: 'ses_00000000000000000000000001',
    state: 'closed',
    data: { title, text: title, revision: 1 },
  }) as unknown as Artifact;

test('options show what they point to, and a missing part never blocks an approval', async () => {
  const value = app([
    decision(
      1,
      {
        form: 'approval',
        options: [
          { id: 'A', label: 'Send it', ref: drafts[0] },
          { id: 'B', label: 'Do not send' },
        ],
        approval: { action: 'Send', text: `The file ${drafts[1]} goes with it.` },
      },
      { fingerprint: 'print-1' },
    ),
  ]);
  value.artifacts[drafts[0]!] = held(drafts[0]!, 'Invitation');
  value.artifacts[drafts[1]!] = held(drafts[1]!, 'Agenda');
  value.fail.add(`reference ${drafts[1]}`);
  await render(value);
  expect(document.querySelector('section[aria-label="Invitation"] h3')!.textContent).toBe(
    'A Send it: Invitation',
  );
  expect(text()).toContain('One attachment could not be shown.');
  expect(button('ASend it').disabled).toBe(false);
  value.fail.clear();
  await click('Try again');
  expect(document.querySelector('section[aria-label="Agenda"]')).not.toBeNull();
  expect(text()).not.toContain('could not be shown');
  await click('ASend it');
  expect(value.answered).toHaveLength(1);
});

test('an approval names its account and subject, and a referenced page is shown', async () => {
  const id = 'art_00000000000000000000000003';
  const value = app([
    decision(
      1,
      {
        form: 'approval',
        refs: [id],
        approval: {
          action: 'Publish',
          account: 'shop@example.test',
          subject: 'Spring sale',
          text: 'Everything is ten percent off.',
        },
      },
      { fingerprint: 'print-2' },
    ),
  ]);
  value.artifacts[id] = {
    ...held(id, 'Poster'),
    data: {
      ...held(id, 'Poster').data,
      file: { id: 'upl_00000000000000000000000001', name: 'poster.html', mediaType: 'text/html' },
    },
  } as Artifact;
  await render(value);
  expect(text()).toContain('Accountshop@example.test');
  expect(text()).toContain('SubjectSpring sale');
  expect(text()).toContain('Not stated: recipients, attachments');
  expect(document.querySelector('section[aria-label="Poster"] iframe')).not.toBeNull();
  // One tap approves, also while the page itself still loads.
  expect(button('AFirst').disabled).toBe(false);
});

test('a typed reply can be stopped from the canvas', async () => {
  const value = app();
  await render(value);
  await click('Conversations');
  await click('Show conversations');
  await click('Import test');
  await click('Show conversations');
  await click('Canvas');
  await click('Write a message');
  await act(async () => {
    const data = { id: 'msg_1', state: 'running', conversationId: conversationId(1) };
    const event = { type: 'conversation.message', sessionId: session(1), data };
    value.events().event(event as never);
    await Promise.resolve();
  });
  await settle();
  expect(has('Stop message')).toBe(true);
  value.fail.add('cancel message 1 msg_1');
  await click('Stop message');
  expect(text()).toContain('The message could not be stopped. Try again.');
});

test('a waiting approval of the conversation stays in sight and leads back to it', async () => {
  const value = app();
  await render(value);
  await click('Conversations');
  await click('Show conversations');
  await click('Import test');
  await act(async () => {
    value.events().event(record(task()));
    value.events().event(record(permission()));
    await Promise.resolve();
  });
  await settle();
  await click('Show conversations');
  await click('Canvas');
  // The covered conversation shows its own line first; the one of the canvas comes after it.
  await click(
    buttons()
      .filter((one) => label(one) === 'Waiting for approval')
      .at(-1)!,
  );
  expect(value.env.route.path()).not.toBe('/canvas');
  expect(text()).toContain('Run a command?');
});

test('a question that opens by itself takes no focus from the message', async () => {
  const value = app([], false);
  await render(value);
  await click('Write a message');
  expect(document.activeElement).toBe(field('Message'));
  value.decisions = [decision(1), decision(2)];
  await changed(value, 1);
  expect(title()).toBe('Question 1?');
  expect(document.activeElement).toBe(field('Message'));
  await click('Next');
  expect(document.activeElement?.textContent).toBe('Question 2?');
});

test('a menu entry of the input row leads to the conversation that it opens beside', async () => {
  const value = app();
  await render(value);
  await click('Write a message');
  await act(async () => {
    const more = button('Add attachment');
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
  const items = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
  expect(items.map((item) => item.textContent.trim())).toContain('Show tasks');
  const entry = items.find((item) => item.textContent.trim() === 'Show tasks')!;
  await click(entry);
  expect(value.env.route.path()).not.toBe('/canvas');
  expect(text()).toContain('Tasks');
});

test('every form of question sends what it asks for', async () => {
  const value = app([
    decision(1, { form: 'multiple' }),
    decision(2, {
      form: 'fields',
      options: undefined,
      fields: [
        { id: 'name', label: 'Name', detail: 'As on the sign' },
        { id: 'place', label: 'Place', value: 'Hall 3' },
      ],
    }),
    decision(3, { form: 'action', options: undefined }),
    decision(4, { options: undefined }),
  ]);
  await render(value);
  expect(button('Send answer').disabled).toBe(true);
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  await click(boxes()[1]!);
  await click(boxes()[0]!);
  await click(boxes()[1]!);
  await click(boxes()[1]!);
  await click('Send answer');
  await write(document.querySelector('label textarea') as HTMLTextAreaElement, 'Pat');
  await click('Send answer');
  await click('Mark as done');
  expect(button('Send answer').disabled).toBe(true);
  await write(field('Your words')!, 'Tomorrow');
  await click('Send answer');
  expect(value.answered.map(({ answer }) => answer)).toMatchObject([
    { option_ids: ['A', 'B'] },
    { values: { name: 'Pat', place: 'Hall 3' } },
    { kind: 'answer' },
    { text: 'Tomorrow' },
  ]);
});

test('a long question is never cut off', async () => {
  const rest = `${'It lies closer to the entrance than last year. '.repeat(4)}Do we take it?`;
  await render(app([decision(1, { question: `The stand is free. ${rest}` })]));
  expect(title()).toBe('The stand is free.');
  expect(text()).toContain(rest);
});

test('a decision shows its facts, and fields alone can be sent beside options', async () => {
  const value = app([
    decision(1, {
      details: [
        { label: 'Amount', value: '120.00 EUR' },
        { label: 'Date', value: 'Friday' },
      ],
      options: [{ id: 'white-matt', label: 'White' }],
      fields: [{ id: 'room', label: 'Room' }],
    }),
    decision(2, { form: 'multiple', options: undefined, fields: [{ id: 'room', label: 'Room' }] }),
    decision(3, { options: undefined }),
  ]);
  await render(value);
  expect(text()).toContain('Amount120.00 EURDateFriday');
  expect(text()).not.toContain('white-matt');
  const room = () => document.querySelector('label textarea') as HTMLTextAreaElement;
  await write(room(), 'Attic');
  await click('Send without an option');
  await write(room(), 'Cellar');
  await click('Send answer');
  await write(field('Your words')!, 'Green');
  await click('Send answer');
  expect(value.answered.map(({ answer }) => answer)).toMatchObject([
    { values: { room: 'Attic' } },
    { values: { room: 'Cellar' }, option_ids: [] },
    { text: 'Green' },
  ]);
});

test('options have names of any length and may stand beside fields', async () => {
  const value = app([
    decision(1, {
      options: [
        { id: 'next_week', label: 'Next week' },
        { id: 'next_month', label: 'Next month' },
      ],
      recommended: 'next_month',
      fields: [{ id: 'room', label: 'Room' }],
    }),
    decision(2, { form: 'multiple', fields: [{ id: 'room', label: 'Room' }] }),
  ]);
  await render(value);
  const room = () => document.querySelector('label textarea') as HTMLTextAreaElement;
  await write(room(), 'Attic');
  await click('BNext month');
  await write(room(), 'Cellar');
  await click(document.querySelector<HTMLInputElement>('input[type=checkbox]')!);
  await click('Send answer');
  expect(value.answered.map(({ answer }) => answer)).toMatchObject([
    { option_ids: ['next_month'], values: { room: 'Attic' } },
    { option_ids: ['A'], values: { room: 'Cellar' } },
  ]);
});

const approval = decision(
  1,
  {
    form: 'approval',
    options: [
      { id: 'A', label: 'Send it' },
      { id: 'B', label: 'Do not send', detail: 'The draft stays' },
    ],
    approval: {
      action: 'Send this mail',
      recipients: ['team@example.test'],
      text: 'The meeting moves to Friday.',
      attachments: [{ name: 'agenda.pdf', sha256: 'a'.repeat(64) }],
    },
  },
  { fingerprint: 'print-1' },
);

test('an approval shows everything, warns and names what was shown', async () => {
  const value = app([approval]);
  await render(value);
  expect(text()).toContain('The meeting moves to Friday.');
  expect(text()).toContain('team@example.test');
  expect(text()).toContain('agenda.pdf');
  expect(text()).toContain('a'.repeat(64));
  expect(text()).toContain('Not stated: account');
  expect(text()).not.toContain('Subject');
  expect(text()).toContain('Once your answer reaches the agent, there is no way back.');
  await click('BDo not send');
  const { answer } = value.answered[0]!;
  expect(answer).toMatchObject({
    option_ids: ['B'],
    fingerprint: 'print-1',
    shown_by: 'screen',
    shown_revision: 1,
  });
  const { shown_at } = answer as typeof answer & { shown_at: string };
  expect(Date.parse(shown_at)).toBeLessThanOrEqual(Date.now());
});

test('a payment shows its facts in the order of the sender', async () => {
  const value = app([
    {
      ...approval,
      content: {
        ...approval.content,
        approval: {
          action: 'Pay the invoice',
          account: 'Household account',
          recipients: ['Example Supplier'],
          text: 'Invoice 4711',
          attachments: [{ name: 'invoice.pdf', sha256: 'b'.repeat(64) }],
          details: [
            { label: 'Amount', value: '120.00 EUR' },
            { label: 'IBAN', value: 'DE00 0000 0000 0000 0000 00' },
          ],
        },
      },
    },
  ]);
  await render(value);
  expect(text()).toContain('Amount120.00 EURIBANDE00 0000 0000 0000 0000 00');
  expect(text()).not.toContain('Not stated');
});

test('an approval can be cancelled only until the agent has it, and is never changed', async () => {
  const sent = { seq: 3, kind: 'answer' as const, option_ids: ['A'] };
  const value = app([{ ...approval, state: 'submitted', answer: sent as never }], false);
  await render(value);
  expect(title()).toBeUndefined();
  await openFromList('Question 1?');
  expect(text()).toContain('Sent, waiting for confirmation');
  expect(text()).toContain('Your answer: A Send it');
  expect(has('Change answer')).toBe(false);
  await click('Cancel before it is sent on');
  expect(value.answered[0]!.answer.kind).toBe('revoke');

  value.decisions = [{ ...value.decisions[0]!, state: 'answered', passed_on: true } as never];
  await changed(value, 1);
  expect(text()).toContain('The agent has your answer. There is no way back.');
  expect(has('Cancel before it is sent on')).toBe(false);
});

test('another answer can be changed, and later and asking back do not answer', async () => {
  const value = app([decision(1), decision(2), decision(3)]);
  await render(value);
  await click('Later');
  await click('Without a time');
  expect(title()).toBe('Question 2?');
  await click('Later');
  await click('Tomorrow 9:00');
  await click('Ask back');
  expect(button('Send question').disabled).toBe(true);
  await write(field('Your question')!, 'Which budget?');
  await click('Send question');
  expect(value.answered.map(({ answer }) => [answer.kind, !!answer.until, answer.text])).toEqual([
    ['later', false, undefined],
    ['later', true, undefined],
    ['question', false, 'Which budget?'],
  ]);

  value.decisions = [
    decision(1, {}, { state: 'answered', answer: { seq: 1, kind: 'answer', option_ids: ['A'] } }),
  ];
  await render(value);
  await openFromList('Question 1?');
  await click('Change answer');
  await click('BSecond');
  expect(value.answered.at(-1)!.answer.option_ids).toEqual(['B']);

  // Also after the work is done; a closed question takes nothing more.
  const chosen = { seq: 1, kind: 'answer', option_ids: ['A'] };
  value.decisions = [decision(1, {}, { state: 'answered', answer: chosen })];
  await render(value);
  await openFromList('Question 1?');
  value.carriedOut = [decision(1, {}, { state: 'done', answer: chosen })];
  value.decisions = [];
  await changed(value, 2);
  expect(text()).toContain('Done');
  expect(has('Change answer')).toBe(true);
  value.carriedOut = [decision(1, {}, { state: 'closed' })];
  await changed(value, 3);
  expect(has('Change answer')).toBe(false);
});

test('own words alone answer a question with fields', async () => {
  const content = { form: 'fields', options: undefined, fields: [{ id: 'room', label: 'Room' }] };
  const value = app([decision(1, content)]);
  await render(value);
  expect(button('Send answer').disabled).toBe(true);
  await write(field('Your words')!, 'No room fits');
  await click('Send answer');
  expect(value.answered[0]!.answer).toMatchObject({ text: 'No room fits' });
  expect(value.answered[0]!.answer.values).toBeUndefined();
});

test('a change of an answer starts from what was answered', async () => {
  const answer = {
    seq: 1,
    kind: 'answer',
    option_ids: ['B'],
    values: { room: 'Attic' },
    text: 'but later',
  };
  const content = { form: 'multiple', fields: [{ id: 'room', label: 'Room' }] };
  const value = app([decision(1, content, { state: 'answered', answer })]);
  await render(value);
  await openFromList('Question 1?');
  await click('Change answer');
  await click('Send answer');
  expect(value.answered[0]!.answer).toMatchObject({
    option_ids: ['B'],
    values: { room: 'Attic' },
    text: 'but later',
  });
});

test('a lost answer is sent again under the same key', async () => {
  const value = app();
  value.take = () => Promise.reject(new TypeError('offline'));
  await render(value);
  await click('AFirst');
  expect(title()).toBe('Question 1?');
  expect(text()).toContain('Not received yet');
  expect(button('AFirst').disabled).toBe(true);
  // Leaving and coming back keeps the waiting answer.
  await openList();
  await click('Question 1?');
  expect(text()).toContain('Not received yet');
  value.take = undefined;
  await click('Try again');
  expect(value.answered[1]!.answer).toEqual(value.answered[0]!.answer);
  expect(title()).toBe('Question 2?');
});

test('a refused answer says why and shows the question as it is now', async () => {
  const value = app();
  const newer = decision(1, { question: 'Question 1, reworded?' }, { revision: 2 });
  value.take = () => {
    value.decisions = [newer, value.decisions[1]!];
    return Promise.resolve({ accepted: false, reason: 'The question changed', decision: newer });
  };
  await render(value);
  await click('AFirst');
  expect(text()).toContain('The question changed');
  expect(title()).toBe('Question 1?');
  expect(button('AFirst').disabled).toBe(true);
  await click('Show the new version');
  expect(title()).toBe('Question 1, reworded?');
  value.take = undefined;
  await click('AFirst');
  expect(value.answered.at(-1)!.answer.revision).toBe(2);
});

const main = () =>
  [...document.querySelectorAll('section[aria-label="Question"] button')].filter((one) =>
    one.className.includes('bg-action '),
  );

test('only an option that the sender names stands out, and never in an approval', async () => {
  const value = app([decision(1, { recommendation: 'Second, it is shorter.' }), decision(2)]);
  await render(value);
  expect(main()).toHaveLength(0);

  value.decisions = [decision(1, { recommendation: 'Second is shorter.', recommended: 'B' })];
  await render(value);
  expect(main().map(label)).toEqual(['BSecond (recommended)']);

  value.decisions = [{ ...approval, content: { ...approval.content, recommended: 'A' } }];
  await render(value);
  expect(main()).toHaveLength(0);

  value.decisions = [decision(1, { options: undefined, recommended: undefined })];
  await render(value);
  await write(field('Your words')!, 'Yes');
  expect(main().map(label)).toEqual(['Send answer']);
});

const sorted = [
  decision(1, { area: 'Business', topic: 'Fair' }),
  decision(2, { area: 'Private', topic: 'Kitchen' }),
  decision(3, { topic: 'Kitchen' }),
  decision(4, { area: 'Private' }),
  decision(5),
];

test('a line of the overview makes its part the stack and never moves to another', async () => {
  const value = app(sorted, false);
  await render(value);
  const lines = () =>
    [...document.querySelectorAll('nav[aria-label="Overview"] button')].map(
      (one) => one.textContent,
    );
  expect(lines()).toEqual([
    'Everything5',
    'Business1',
    'Fair1',
    'Private3',
    'Kitchen2',
    'Other1',
    'Other1',
  ]);
  expect(title()).toBe('Question 1?');
  await click('Private');
  expect(counter()).toBe('3 left in Private');
  expect(title()).toBe('Question 2?');
  expect(pressed('Private')).toBe('true');
  for (let i = 0; i < 3; i++) await click('AFirst');
  expect(title()).toBeUndefined();
  expect(text()).toContain('Private is done.');
  await click('Continue with everything else, 2 left');
  expect(counter()).toBe('2 left');
  expect(title()).toBe('Question 1?');

  // A card of the chosen part stays when the part is picked.
  await click('Fair');
  expect(title()).toBe('Question 1?');
  await click('Everything');
  expect(title()).toBe('Question 1?');
});

const overviewLines = () =>
  [...document.querySelectorAll('nav[aria-label="Overview"] button')].map((one) => one.textContent);

test('many topics show only under the chosen part, the rest behind "more"', async () => {
  const value = app(
    [
      ...Array.from({ length: 9 }, (_, n) =>
        decision(n + 1, { area: 'Private', topic: `Topic ${n + 1}` }),
      ),
      decision(10, { topic: 'Garden' }),
      decision(11),
    ],
    false,
  );
  await render(value);
  expect(overviewLines()).toEqual(['Everything11', 'Private9', 'Other2']);

  await click('Private');
  const listed = [1, 2, 3, 4, 5, 6, 7].map((n) => `Topic ${n}1`);
  expect(overviewLines()).toEqual(['Everything11', 'Private9', ...listed, '2 more', 'Other2']);
  await click('2 more');
  expect(overviewLines()).toEqual([
    'Everything11',
    'Private9',
    ...listed,
    'Topic 81',
    'Topic 91',
    'Other2',
  ]);

  await click('Other');
  expect(counter()).toBe('2 left in Other');
  expect(pressed('Other')).toBe('true');
  expect(overviewLines()).toEqual(['Everything11', 'Private9', 'Other2', 'Garden1']);
});

test('a short context and few short facts stand under the question, dates as written here', async () => {
  const details = [
    { label: 'Due', value: '2027-03-05' },
    { label: 'Code', value: '2027-02-30' },
  ];
  await render(app([decision(1, { context: 'A short reason.', details })], false));
  const card = () => document.querySelector('section[aria-label="Question"]')!;
  expect(card().hasAttribute('data-wide')).toBe(false);
  expect(text()).toContain('A short reason.');
  const written = new Date(2027, 2, 5).toLocaleDateString(undefined, { dateStyle: 'medium' });
  expect([...card().querySelectorAll('dd')].map((one) => one.textContent)).toEqual([
    written,
    '2027-02-30',
  ]);

  const four = [...details, ...details];
  await render(app([decision(1, { details: four })], false));
  expect(card().hasAttribute('data-wide')).toBe(true);
  await render(app([decision(1, { question: `${'word '.repeat(60)}?` })], false));
  expect(card().hasAttribute('data-long')).toBe(true);
});

test('a late confirmation leaves the part that was chosen meanwhile', async () => {
  const sent = { state: 'answered', answer: { seq: 1, kind: 'answer', option_ids: ['A'] } };
  const value = app(
    [
      decision(1, { area: 'Business', topic: 'Fair' }),
      decision(2, { area: 'Business', topic: 'Fair' }),
      decision(3, { area: 'Private' }, sent),
      decision(4, { area: 'Business', topic: 'News' }),
      decision(5, { area: 'Business', topic: 'Fair' }),
    ],
    false,
  );
  let confirm = () => {};
  value.take = (id) =>
    new Promise((resolve) => {
      confirm = () => {
        const taken = { ...value.decisions.find((one) => one.id === id)!, ...sent } as never;
        value.decisions = value.decisions.map((one) => (one.id === id ? taken : one));
        resolve({ accepted: true, decision: taken });
      };
    });
  const arrive = async () => {
    await act(async () => {
      confirm();
      await Promise.resolve();
    });
    await settle();
  };
  await render(value);
  await click('AFirst');
  await click('Private');
  await arrive();
  expect(text()).toContain('Private is done.');
  expect(title()).toBeUndefined();

  // The card belongs to the part that is picked meanwhile, so the next one comes from there.
  await click('Everything');
  expect(title()).toBe('Question 2?');
  await click('AFirst');
  await click('Fair');
  await arrive();
  expect(title()).toBe('Question 5?');
});

test('a phone picks the part in the full list and opens any question from it', async () => {
  const value = app(sorted);
  await render(value);
  expect(document.querySelector('nav[aria-label="Overview"]')).toBeNull();
  await openList();
  await click('Fair');
  expect(counter()).toBe('1 left in Fair');
  await openFromList('Question 5?');
  expect(title()).toBe('Question 5?');
  expect(counter()).toBe('5 left');
  await openList();
  await openList();
  expect(title()).toBe('Question 5?');
});

test('the last answer can be taken back until its sender has read it', async () => {
  const value = app();
  await render(value);
  expect(undo().disabled).toBe(true);
  value.take = (_id, answer) => {
    const taken = decision(1, {}, { state: 'answered', answer: { seq: 1, ...answer } });
    value.decisions = [taken, decision(2)];
    return Promise.resolve({ accepted: true, decision: taken });
  };
  await click('AFirst');
  expect(title()).toBe('Question 2?');
  expect(undo().disabled).toBe(false);
  value.take = () => {
    value.decisions = [decision(1), decision(2)];
    return Promise.resolve({ accepted: true, decision: decision(1) });
  };
  await click('Undo');
  expect(value.answered.at(-1)!.id).toBe(decisionId(1));
  expect(title()).toBe('Question 1?');
  expect(value.answered.at(-1)!.answer.kind).toBe('revoke');
  expect(undo().disabled).toBe(true);

  value.take = (_id, answer) => {
    const taken = decision(1, {}, { state: 'answered', answer: { seq: 2, ...answer } });
    value.decisions = [taken, decision(2)];
    return Promise.resolve({ accepted: true, decision: taken });
  };
  await click('AFirst');
  expect(undo().disabled).toBe(false);
  value.decisions = [{ ...value.decisions[0]!, passed_on: true }, decision(2)];
  await changed(value, 4);
  expect(undo().disabled).toBe(true);
});

test('after a question back the next card comes, and the reply brings it back on top', async () => {
  const value = app();
  await render(value);
  const asked = decision(1, {}, { state: 'clarifying', answer: { seq: 1, kind: 'question' } });
  value.take = () => {
    value.decisions = [asked, decision(2)];
    return Promise.resolve({ accepted: true, decision: asked });
  };
  await click('Ask back');
  await write(field('Your question')!, 'Which budget?');
  await click('Send question');
  expect(title()).toBe('Question 2?');
  expect(counter()).toBe('1 left');
  await openList();
  expect(text()).toContain('Asked back (1)');
  await openList();

  value.decisions = [
    decision(1, { context: 'Two offers.' }, { report: 'The one for spring.' }),
    decision(2),
  ];
  await changed(value, 2);
  expect(counter()).toBe('2 left');
  expect(title()).toBe('Question 2?');
  await click('Previous');
  const words = text();
  expect(words.indexOf('web-agent wrote: The one for spring.')).toBeGreaterThan(-1);
  expect(words.indexOf('web-agent wrote:')).toBeLessThan(words.indexOf('Two offers.'));
});

test('what arrives while a card is read only changes the numbers', async () => {
  const value = app([decision(2)], false);
  await render(value);
  const urgent = decision(3, { deadline: '2030-01-01T00:00:00.000Z' });
  value.decisions = [decision(2), urgent];
  await changed(value, 1);
  expect(title()).toBe('Question 2?');
  expect(counter()).toBe('2 left');
});

const items = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
async function openMenu(init: KeyboardEventInit) {
  await act(async () => {
    const head = document.querySelector('h2[tabindex]')!;
    head.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    await Promise.resolve();
  });
  await settle();
}

test('the head of the card has a menu for what is rarely wanted', async () => {
  const value = app(sorted);
  await render(value);
  await openMenu({ key: 'a' });
  expect(items()).toHaveLength(0);
  await openMenu({ key: 'F10', shiftKey: true });
  expect(items().map((one) => one.textContent)).toEqual([
    'Ask back',
    'Later: in 1 hour',
    'Later: tomorrow 9:00',
    'Later: Monday 9:00',
    'Later: without a time',
    'Only Business',
    'Only Fair',
    'Show all questions',
  ]);
  const choose = (name: string) => click(items().find((one) => one.textContent === name)!);
  await choose('Only Fair');
  expect(counter()).toBe('1 left in Fair');
  await openMenu({ key: 'ContextMenu' });
  expect(items().map((one) => one.textContent)).not.toContain('Only Fair');
  await openMenu({ key: 'ContextMenu' });
  await choose('Ask back');
  expect(field('Your question')).not.toBeNull();
  await openMenu({ key: 'ContextMenu' });
  await choose('Show all questions');
  expect(text()).toContain('To decide');
  await openList();
  await openMenu({ key: 'ContextMenu' });
  await choose('Later: without a time');
  expect(value.answered.at(-1)!.answer).toMatchObject({ kind: 'later' });
});

test('a row of the list says what is pressing, and Back closes the list', async () => {
  const value = app([
    decision(1, { deadline: '2020-01-01T09:00:00.000Z', topic: 'Fair' }),
    decision(2, { deadline: '2030-01-01T09:00:00.000Z' }),
  ]);
  await render(value);
  await openList();
  expect(text()).toContain('Overdue · web-agent · Fair');
  expect(text()).toContain('Due ');
  await act(async () => {
    (value.env.route as unknown as { dismiss: () => void }).dismiss();
    await Promise.resolve();
  });
  await settle();
  expect(text()).not.toContain('To decide');
  expect(title()).toBe('Question 1?');
});

test('a series takes late arrivals without moving the shown question', async () => {
  const series = { key: 'weekly', edition: '1', title: 'Weekly review' };
  const value = app([decision(1, { series }), decision(2, { series })]);
  await render(value);
  await openList();
  expect(text()).toContain('2 questions');
  await click('Weekly review');
  expect(text()).toContain('Weekly review · 1 of 2');
  value.decisions = [...value.decisions, decision(3, { series }), decision(4, { series })];
  await changed(value, 1);
  expect(title()).toBe('Question 1?');
  expect(text()).toContain('Weekly review · 1 of 4');
  for (const next of [2, 3, 4]) {
    await click('AFirst');
    expect(title()).toBe(`Question ${next}?`);
  }
});

test('beside the list a question is open and stays, also when its sender closes it', async () => {
  const value = app([decision(1, { deadline: '2020-01-01T09:00:00.000Z' }), decision(2)], false);
  await render(value);
  expect(title()).toBe('Question 1?');
  expect(text()).toContain('Overdue since');
  const closed = decision(1, {}, { state: 'closed', closed_reason: 'answered_elsewhere' });
  value.decisions = [value.decisions[1]!];
  value.carriedOut = [{ ...closed, report: 'Yes, Friday' }];
  await changed(value, 1);
  expect(text()).toContain('Answered in chat, according to web-agent');
  expect(text()).toContain('web-agent wrote: Yes, Friday');
  expect(has('AFirst')).toBe(false);
  await click('Next');
  expect(title()).toBe('Question 2?');
});

test('a question shows what it points to and leads to a related one', async () => {
  const id = 'art_00000000000000000000000001';
  const value = app([
    decision(1, {
      context: 'Two drafts are ready.',
      recommendation: 'A, it is shorter.',
      refs: [id, decisionId(2), 'doc_00000000000000000000000001'],
    }),
    decision(2),
  ]);
  value.artifacts[id] = {
    id,
    sessionId: 'ses_00000000000000000000000001',
    state: 'closed',
    data: { title: 'Draft A', text: 'Hello **there**', revision: 1 },
  } as unknown as Artifact;
  value.fail.add(`reference ${id}`);
  await render(value);
  expect(text()).toContain('Two drafts are ready.');
  expect(text()).toContain('Recommended: A, it is shorter.');
  expect(text()).toContain('Not shown here: doc_');
  expect(text()).toContain('The content could not be loaded.');
  value.fail.clear();
  await click('Try again');
  expect(document.querySelector('section[aria-label="Draft A"] strong')?.textContent).toBe('there');
  expect(value.log).not.toContain('artifact seen');
  await click('Open related question');
  expect(title()).toBe('Question 2?');
});

test('a list that cannot be read offers to try again', async () => {
  const value = app();
  value.fail.add('decisions');
  await render(value);
  expect(text()).toContain('The questions could not be loaded.');
  value.fail.clear();
  await click('Try again');
  expect(text()).toContain('Question 1?');
});

test('the text key opens the one input row, Escape closes it and the draft survives', async () => {
  const value = app();
  await render(value);
  await click('Write a message');
  await write(field('Message')!, 'half a thought');
  expect(document.querySelectorAll('textarea[aria-label="Message"]')).toHaveLength(1);
  await act(async () => {
    field('Message')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
  });
  expect(field('Message')).toBeNull();
  await click('Conversations');
  expect(field('Message')!.value).toBe('half a thought');
  await click('Show conversations');
  await click('Canvas');
  await click('Write a message');
  expect(field('Message')!.value).toBe('half a thought');
  await click('Close text');
  expect(field('Message')).toBeNull();
});

test('a call started here stays on the canvas with one call bar and survives leaving', async () => {
  const value = app();
  await render(value);
  await click('Start call');
  expect(value.env.route.path()).toBe('/canvas');
  expect(document.querySelectorAll('[aria-label="Current call"]')).toHaveLength(1);
  expect(has('Start call')).toBe(false);
  expect(has('End call')).toBe(true);
  // The card of a phone keeps the whole call bar.
  expect(has('End call')).toBe(true);
  expect(has('Write a message')).toBe(true);
  await click('Conversations');
  expect(document.querySelectorAll('[aria-label="Current call"]')).toHaveLength(1);
  expect(value.log).not.toContain('finish');
});

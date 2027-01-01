import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import {
  conversationId,
  entry,
  fakes,
  permission,
  record,
  session,
  snapshot,
  spoken,
} from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { touchQuery } = await import('../../apps/web/platform/browser');
const { webKitClipboard } = await import('../../apps/web/platform/paste');

let unmount = () => {};
let restoreNavigator = () => {};
afterEach(async () => {
  restoreNavigator();
  restoreNavigator = () => {};
  sessionStorage.clear();
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
}
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a, [role=menuitem]')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name,
  );
const labelled = <T extends HTMLElement>(name: string) =>
  document.querySelector<T>(`[aria-label="${name}"]`)!;
const page = () => document.body.textContent;
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}
const click = (name: string) => push(() => named(name)!.click());

/** React tracks the value itself, so the native setter has to be used. */
async function type(name: string, value: string) {
  const field = labelled<HTMLTextAreaElement>(name);
  await push(() => {
    Reflect.set(Object.getPrototypeOf(field) as object, 'value', value, field);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const press = (name: string, shiftKey = false) =>
  push(() =>
    labelled(name).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true }),
    ),
  );
const enter = async (init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await push(() => labelled('Message').dispatchEvent(event));
  return event;
};
const file = (name: string, mediaType: string, size = 3) =>
  new File(['x'.repeat(size)], name, { type: mediaType });
function transfer(files: File[], types = ['Files']) {
  return { files, types };
}
async function fire(node: Element, type: string, key: string, data: unknown, more = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { [key]: data, ...more });
  await push(() => node.dispatchEvent(event));
  return event;
}
async function choose(input: string, files: File[]) {
  const node = labelled<HTMLInputElement>(input);
  Object.defineProperty(node, 'files', { configurable: true, value: files });
  await push(() => node.dispatchEvent(new Event('change', { bubbles: true })));
}

function webKit(read: (() => Promise<ClipboardItem[]>) | undefined) {
  const navigator = document.defaultView!.navigator;
  const properties = {
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1',
    vendor: 'Apple Computer, Inc.',
    clipboard: { read },
  };
  const saved = Object.keys(properties).map(
    (key) => [key, Object.getOwnPropertyDescriptor(navigator, key)] as const,
  );
  Object.entries(properties).forEach(([key, value]) =>
    Object.defineProperty(navigator, key, { configurable: true, value }),
  );
  restoreNavigator = () =>
    saved.forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else Reflect.deleteProperty(navigator, key);
    });
}
const clipboardItems = (...texts: string[]) =>
  texts.map<ClipboardItem>((text) => ({
    types: ['text/plain'],
    presentationStyle: 'unspecified',
    getType: () => Promise.resolve(new Blob([text], { type: 'text/plain' })),
  }));

/** Model native textarea insertion, which Happy DOM does not implement. */
async function nativePaste(text: string, files: File[] = []) {
  const field = labelled<HTMLTextAreaElement>('Message');
  const value =
    field.value.slice(0, field.selectionStart) + text + field.value.slice(field.selectionEnd);
  const paste = await fire(field, 'paste', 'clipboardData', transfer(files));
  expect(paste.defaultPrevented).toBe(false);
  await type('Message', value);
}

test('only Safari and iOS WebKit shells attempt multi-item clipboard reads', () => {
  const probe = (userAgent: string, vendor = '', maxTouchPoints = 0) =>
    webKitClipboard({ userAgent, vendor, maxTouchPoints });
  expect(probe('iPhone AppleWebKit/605.1.15 CriOS/140')).toBe(true);
  expect(probe('iPad AppleWebKit/605.1.15 FxiOS/140')).toBe(true);
  expect(probe('Macintosh AppleWebKit/605.1.15 Safari/605', '', 5)).toBe(true);
  expect(probe('Macintosh AppleWebKit/605.1.15 Safari/605', 'Apple Computer, Inc.')).toBe(true);
  expect(probe('Macintosh AppleWebKit/537.36 Chrome/140', 'Google Inc.')).toBe(false);
  expect(probe('Macintosh AppleWebKit/537.36 Chrome/140', 'Apple Computer, Inc.')).toBe(false);
  expect(probe('Firefox/140', 'Apple Computer, Inc.')).toBe(false);
  expect(probe('Android AppleWebKit/537.36 Chrome/140')).toBe(false);
});

test('WebKit starts reading during paste and completes three items with one newline between them', async () => {
  let started = false;
  webKit(() => {
    started = true;
    return Promise.resolve(clipboardItems('First\r\n', 'Second\n\n', '\nThird\n'));
  });
  const app = fakes();
  await render(app);
  const paste = await fire(labelled('Message'), 'paste', 'clipboardData', transfer([]));
  expect(started).toBe(true);
  expect(paste.defaultPrevented).toBe(false);
  // The browser's first item stays visible until its own input event has happened.
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('');
  await type('Message', 'First\n');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('First\nSecond\nThird\n');
  expect(labelled<HTMLTextAreaElement>('Message').selectionStart).toBe(19);
  expect(app.sent).toEqual([]);
});

for (const mode of [
  'single',
  'denied',
  'throws',
  'missing',
  'different',
  'image-first',
  'blob-error',
] as const) {
  test(`WebKit keeps the native paste without an error when clipboard recovery is ${mode}`, async () => {
    webKit(
      mode === 'missing'
        ? undefined
        : () => {
            if (mode === 'denied') return Promise.reject(new Error('Denied'));
            if (mode === 'throws') throw new Error('Unavailable');
            if (mode === 'single') return Promise.resolve(clipboardItems('First'));
            const items = clipboardItems(mode === 'different' ? 'Other' : 'First', 'Second');
            if (mode === 'image-first') items[0] = { ...items[0]!, types: ['image/png'] };
            if (mode === 'blob-error')
              items[1]!.getType = () => Promise.reject(new Error('Unavailable'));
            return Promise.resolve(items);
          },
    );
    const app = fakes();
    await render(app);
    await nativePaste('First');
    expect(labelled<HTMLTextAreaElement>('Message').value).toBe('First');
    expect(document.querySelector('[role=alert]')).toBeNull();
  });
}

for (const selection of [false, true]) {
  test(`WebKit completes a paste ${selection ? 'over a selection' : 'in the middle of text'} at its original position`, async () => {
    webKit(() => Promise.resolve(clipboardItems('First', 'Second', 'Third')));
    await render(fakes());
    await type('Message', 'Before replace After');
    labelled<HTMLTextAreaElement>('Message').setSelectionRange(7, selection ? 14 : 7);
    await nativePaste('First');
    const expected = 'Before First\nSecond\nThird' + (selection ? ' After' : 'replace After');
    const field = labelled<HTMLTextAreaElement>('Message');
    expect(field.value).toBe(expected);
    expect(field.selectionStart).toBe(25);
    expect(field.selectionEnd).toBe(25);
  });
}

for (const change of [
  'typing',
  'send',
  'failed-send',
  'conversation',
  'conversation-and-back',
] as const) {
  test(`a late WebKit clipboard result cannot replace the draft after ${change}`, async () => {
    const pending = Promise.withResolvers<ClipboardItem[]>();
    webKit(() => pending.promise);
    const app = fakes();
    await render(app);
    await click('Release notes');
    await nativePaste('First');
    expect(labelled<HTMLTextAreaElement>('Message').value).toBe('First');
    if (change === 'typing') await type('Message', 'First typed');
    if (change === 'failed-send') app.fail.add('send 2');
    if (change === 'send' || change === 'failed-send') await click('Send');
    if (change.startsWith('conversation')) await click('New conversation');
    if (change === 'conversation-and-back') await click('Release notes');
    pending.resolve(clipboardItems('First', 'Second', 'Third'));
    await settle();
    const expected =
      change === 'typing'
        ? 'First typed'
        : change === 'failed-send' || change === 'conversation-and-back'
          ? 'First'
          : '';
    expect(labelled<HTMLTextAreaElement>('Message').value).toBe(expected);
    if (change === 'conversation') {
      await click('Release notes');
      expect(labelled<HTMLTextAreaElement>('Message').value).toBe('First');
    }
  });
}

test('WebKit recovery retains text together with a real image attachment', async () => {
  webKit(() => Promise.resolve(clipboardItems('First', 'Second', 'Third')));
  const app = fakes();
  await render(app);
  await click('Release notes');
  await nativePaste('First', [file('chat.png', 'image/png')]);
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('First\nSecond\nThird');
  expect(labelled('Attachments').querySelector('img')!.getAttribute('alt')).toBe('chat.png');
  await click('Send');
  expect(app.sent).toEqual([{ text: 'First\nSecond\nThird', attachments: ['upl_1'] as never }]);
});

test('Enter sends typed text from the start page into a new conversation', async () => {
  const app = fakes();
  await render(app);
  expect(named('Send')).toBeUndefined();
  await type('Message', 'Hello');
  expect(Boolean(named('Start conversation'))).toBe(true);
  expect(Boolean(named('Send'))).toBe(true);
  await press('Message', true);
  expect(app.sent).toEqual([]);
  await press('Message');
  expect(app.log).toContain('create');
  expect(app.log).toContain('send 1');
  expect(app.log).not.toContain('start');
  expect(app.sent).toEqual([{ text: 'Hello' }]);
  expect(named('Start call')).toBeDefined();
  expect(named('Resume conversation')).toBeUndefined();
  expect(document.querySelectorAll('[aria-label="Start call"]').length).toBe(1);
});
test('sending into an older conversation selects it first and keeps drafts apart', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  await type('Message', 'Add a line');
  await click('New conversation');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('');
  await click('Release notes');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Add a line');
  await click('Send');
  expect(app.log.indexOf('resume 2')).toBeLessThan(app.log.indexOf('send 2'));
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('');
});
test('files are chosen, previewed, removed and uploaded with the message', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  await choose('Choose files', [file('a.png', 'image/png'), file('notes.txt', '')]);
  expect(labelled('Attachments').querySelector('img')!.getAttribute('alt')).toBe('a.png');
  expect(page()).toContain('notes.txt');
  await click('Remove a.png');
  expect(app.env.released).toBe(1);
  await choose('Choose files', [file('b.png', 'image/png')]);
  app.fail.add('send 2');
  await click('Send');
  expect(page()).toContain('Not sent. send 2');
  app.fail.clear();
  await click('Send');
  expect(app.sent).toEqual([{ text: '', attachments: ['upl_3', 'upl_4'] as never }]);
  // The retry repeats the same keys, so the server stores nothing twice.
  expect(app.keys.slice(0, 2)).toEqual(app.keys.slice(2, 4));
  expect(app.log).toContain('upload 2 notes.txt text/plain');
  expect(document.querySelector('[aria-label=Attachments]')).toBeNull();
  expect(app.env.released).toBe(2);
});
test('a retry from the start page stays in the conversation it created', async () => {
  const app = fakes();
  await render(app);
  await type('Message', 'Once');
  app.fail.add('send 1');
  await click('Send');
  app.fail.clear();
  // Another conversation gets selected before the retry.
  await click('Release notes');
  await click('Start call');
  await click('End call');
  await click('New conversation');
  app.log.length = 0;
  await click('Send');
  expect(app.log).not.toContain('create');
  expect(app.log.indexOf('resume 1')).toBeLessThan(app.log.indexOf('send 1'));
});
test('what is being sent cannot be changed, and nothing else is lost', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  let deliver = () => {};
  const held = new Promise<void>((resolve) => (deliver = resolve));
  const send = app.ports.api.send.bind(app.ports.api);
  app.ports.api.send = async (...args) => {
    await held;
    return send(...args);
  };
  await choose('Choose files', [file('a.png', 'image/png')]);
  await click('Send');
  await choose('Choose files', [file('b.png', 'image/png')]);
  await click('Remove a.png');
  await type('Message', 'more');
  expect(labelled('Attachments').querySelectorAll('li')).toHaveLength(1);
  await push(deliver);
  expect(app.sent).toEqual([{ text: '', attachments: ['upl_1'] as never }]);
});
test('a draft on the start page cannot take over a running call', async () => {
  const app = fakes();
  await render(app);
  await type('Message', 'later');
  await click('Release notes');
  await click('Start call');
  await click('New conversation');
  expect(named('Send')!.hasAttribute('disabled')).toBe(true);
});
test('an unanswered message status is read once and its terminal state survives history reload', async () => {
  const app = fakes();
  app.histories[conversationId(2)] = [
    { ...entry(2, 1, 'user', 'Lost one'), origin: 'typed', typedMessageId: 'txt_9' as never },
  ];
  app.states['txt_9'] = {
    id: 'txt_9' as never,
    conversationId: conversationId(2),
    input: { text: 'Lost one' },
    state: 'failed',
    error: 'Text response failed',
  };
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Text response failed');
  // A known terminal state is retained without another request.
  app.fail.add('message 2 txt_9');
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(1)));
  expect(app.log).not.toContain('message 2 txt_9');
  expect(page()).toContain('Lost one');
  expect(page()).toContain('Text response failed');
});
test('a stored failure wins over a state the stream stopped following', async () => {
  const app = fakes();
  const lost = { ...entry(2, 1, 'user', 'Lost one'), origin: 'typed' as const };
  app.histories[conversationId(2)] = [{ ...lost, typedMessageId: 'txt_9' as never }];
  const message = {
    id: 'txt_9' as never,
    conversationId: conversationId(2),
    input: { text: 'Lost one' },
  };
  app.states['txt_9'] = { ...message, state: 'failed', error: 'Text response failed' };
  await render(app);
  await push(() => app.events().snapshot(snapshot(2)));
  await push(() =>
    app.events().event({
      type: 'conversation.message',
      sessionId: session(2),
      data: { ...message, state: 'running' },
    } as never),
  );
  await click('Release notes');
  expect(page()).toContain('Text response failed');
  expect(page()).not.toContain('Working on it');
});
test('a running typed answer catches up from its stored state and then follows streamed text', async () => {
  const app = fakes();
  const id = 'txt_9' as never;
  const input = {
    ...entry(2, 1, 'user', 'Question'),
    origin: 'typed' as const,
    typedMessageId: id,
  };
  app.histories[conversationId(2)] = [input];
  const message = {
    id,
    conversationId: conversationId(2),
    input: { text: input.text },
    state: 'running' as const,
  };
  app.states['txt_9'] = { ...message, response: 'Stored preview' };
  const publish = (response: string) =>
    push(() =>
      app.events().event({
        type: 'conversation.message',
        sessionId: session(2),
        data: { ...message, response },
      } as never),
    );
  await render(app);
  await push(() => app.events().snapshot(snapshot(2)));
  await publish('Stored');
  await click('Release notes');
  expect(page()).toContain('Stored preview');
  await publish('Stored preview and more');
  expect(page()).toContain('Stored preview and more');
});
test('without a type list any file is attached, and one the model cannot read says so', async () => {
  const app = fakes();
  delete app.policy.mediaTypes;
  app.ports.api.conversationTextModel = () =>
    Promise.resolve({ selectable: true, nativeMediaTypes: ['image/png'] });
  await render(app);
  // The start page says it too, from the selected conversation.
  await choose('Choose files', [file('a.zip', ''), file('b.txt', 'text/plain')]);
  expect(labelled('Attachments').textContent).toContain('Model can’t read it');
  await click('Remove a.zip');
  expect(labelled('Attachments').textContent).not.toContain('Model can’t read it');
});
test('the limits of the server are applied before anything is sent', async () => {
  const app = fakes();
  await render(app);
  await choose('Choose files', [file('big.png', 'image/png', 101)]);
  expect(page()).toContain('big.png is too large. The limit is 100 B.');
  await choose('Choose files', [file('clip.mp4', 'video/mp4')]);
  expect(page()).toContain('clip.mp4 has a file type that is not allowed.');
  await choose('Choose files', [file('none.txt', 'text/plain', 0)]);
  expect(page()).toContain('none.txt is empty.');
  await choose(
    'Choose files',
    [1, 2, 3].map((n) => file(`${n}.txt`, 'text/plain')),
  );
  expect(page()).toContain('Only 2 files fit in one message.');
  expect(app.log.filter((line) => line.startsWith('upload'))).toEqual([]);
});
test('files can be dropped on the conversation and pasted into the field', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  const log = document.querySelector('[role=log]')!;
  await fire(log, 'dragenter', 'dataTransfer', transfer([], ['text/plain']));
  expect(page()).not.toContain('Drop files to attach');
  await fire(log, 'dragenter', 'dataTransfer', transfer([]));
  expect(page()).toContain('Drop files to attach');
  const zone = document.querySelector('[data-drop]')!;
  await fire(log, 'dragleave', 'dataTransfer', transfer([]), { relatedTarget: log });
  expect(page()).toContain('Drop files to attach');
  await fire(zone, 'dragleave', 'dataTransfer', transfer([]), { relatedTarget: null });
  expect(page()).not.toContain('Drop files to attach');
  await fire(log, 'dragover', 'dataTransfer', transfer([]));
  await fire(log, 'drop', 'dataTransfer', transfer([file('drop.txt', 'text/plain')]));
  expect(page()).toContain('drop.txt');
  expect(page()).not.toContain('Drop files to attach');
  const field = labelled('Message');
  const empty = await fire(field, 'paste', 'clipboardData', transfer([]));
  expect(empty.defaultPrevented).toBe(false);
  await fire(field, 'paste', 'clipboardData', transfer([file('paste.png', 'image/png')]));
  expect(labelled('Attachments').querySelectorAll('li')).toHaveLength(2);
});
test('pasting text with an image keeps native text insertion and attaches the image', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  const text = 'First message\nSecond message\nLast message\n';
  const paste = await fire(labelled('Message'), 'paste', 'clipboardData', {
    ...transfer([file('chat.png', 'image/png')]),
    getData: () => text,
  });
  // Cancelling paste discards the browser's text insertion, including text beside files.
  expect(paste.defaultPrevented).toBe(false);
  // Happy DOM does not perform native paste. Model the input event it produces.
  await type('Message', text);
  expect(app.sent).toEqual([]);
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe(text);
  expect(labelled('Attachments').querySelector('img')!.getAttribute('alt')).toBe('chat.png');
  await click('Send');
  expect(app.sent).toEqual([{ text, attachments: ['upl_1'] as never }]);
});
test('a multiline text paste stays native and does not send at its line breaks', async () => {
  const app = fakes();
  await render(app);
  const text = Array.from({ length: 15 }, (_, i) => `Invented message ${i + 1}`).join('\n') + '\n';
  const paste = await fire(labelled('Message'), 'paste', 'clipboardData', {
    ...transfer([], ['text/plain', 'text/html']),
    getData: () => text,
  });
  expect(paste.defaultPrevented).toBe(false);
  await type('Message', text);
  expect(app.sent).toEqual([]);
  await click('Send');
  expect(app.sent).toEqual([{ text }]);
});
test('a touch device offers camera, photos and files behind the plus', async () => {
  const app = fakes([touchQuery]);
  await render(app);
  for (const [entry, input] of [
    ['Camera', 'Take a photo'],
    ['Photos', 'Choose photos'],
    ['Files', 'Choose files'],
  ] as const) {
    let opened = false;
    labelled(input).click = () => (opened = true);
    await push(() =>
      named('Add attachment')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      ),
    );
    await click(entry);
    expect(opened).toBe(true);
  }
  expect(labelled('Take a photo').getAttribute('capture')).toBe('environment');
});
test('without touch the plus menu offers photos and files but no camera', async () => {
  const app = fakes();
  await render(app);
  let opened = false;
  labelled('Choose files').click = () => (opened = true);
  await push(() =>
    named('Add attachment')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ),
  );
  expect(named('Camera')).toBeUndefined();
  await click('Files');
  expect(opened).toBe(true);
  expect(labelled('Choose files').getAttribute('accept')).toBe('image/png,text/plain');
});
test('typed text goes to the call and an attachment moves it to the text model, shown only by the model icon', async () => {
  const app = fakes();
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => ({
    ...(await read(catalog)),
    typedInput: { direct: true, model: 'text-a', selectable: true },
  });
  await render(app);
  expect(labelled<HTMLTextAreaElement>('Message').placeholder).toBe('Message');
  await click('Start conversation');
  expect(labelled<HTMLTextAreaElement>('Message').placeholder).toBe('Write to the call');
  expect(page()).not.toContain('Text · text-a');
  await fire(
    labelled('Message'),
    'paste',
    'clipboardData',
    transfer([file('shelf.png', 'image/png')]),
  );
  expect(page()).not.toContain('goes to the text model');
  expect(labelled<HTMLTextAreaElement>('Message').placeholder).toBe('Message');
  expect(named('Model and reasoning')?.textContent).toContain('Text · ');
});
test('the plus menu keeps rare actions below the attachments', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() =>
    named('Add attachment')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ),
  );
  const labels = [...document.querySelectorAll('[role=menuitem]')].map((node) =>
    node.textContent.trim(),
  );
  expect(labels.slice(0, 2)).toEqual(['Photos', 'Files']);
  expect(labels).toContain('Show tasks');
  expect(document.querySelector('[role=separator]')).not.toBeNull();
});
test('typing and muting work during a call; hanging up stays beside send', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  expect(page()).toContain('Listening');
  await click('Mute microphone');
  expect((named('Interrupt') as HTMLButtonElement).disabled).toBe(true);
  expect(page()).toContain('Microphone muted');
  expect(labelled<HTMLTextAreaElement>('Message').placeholder).toBe('Message');
  expect(named('Unmute microphone')?.getAttribute('aria-pressed')).toBe('true');
  expect(named('Unmute microphone')?.textContent?.trim()).toBe('Unmute');
  await click('Unmute microphone');
  expect(named('Mute microphone')?.getAttribute('aria-pressed')).toBe('false');
  expect(named('Mute microphone')?.textContent?.trim()).toBe('Mute');
  expect(app.log.filter((line) => line.startsWith('mute'))).toEqual(['mute true', 'mute false']);
  await type('Message', 'While talking');
  expect(named('End call')).toBeDefined();
  await click('Send');
  expect(app.sent).toEqual([{ text: 'While talking' }]);
  expect(app.log.filter((line) => line.startsWith('resume'))).toEqual([]);
  await click('Mute microphone');
  await click('End call');
  await click('Start call');
  expect(named('Mute microphone')).toBeDefined();
});
test('typed messages show their attachments, progress and failure', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const reference = `/v1/conversations/${conversationId(1)}/attachments`;
  const image = `${reference}/upl_${'1'.repeat(26)}`;
  const document = `${reference}/upl_${'2'.repeat(26)}`;
  await push(() =>
    app.events().event(
      spoken({
        ...entry(1, 5, 'user', ''),
        origin: 'typed',
        typedMessageId: 'txt_1' as never,
        attachments: [
          { kind: 'image', reference: image, name: 'a.png', mediaType: 'image/png' },
          { kind: 'file', reference: document, name: 'b.pdf', mediaType: 'application/pdf' },
          {
            kind: 'image',
            reference: 'https://example.com/p',
            name: 'far',
            mediaType: 'image/png',
          },
        ],
      }),
    ),
  );
  const images = labelled('Attached').querySelectorAll('img');
  expect([...images].map((image) => image.getAttribute('alt'))).toEqual(['a.png']);
  expect(images[0]?.getAttribute('src')).toBe(image);
  expect(named('b.pdf')!.getAttribute('href')).toBe(document);
  // The opened picture is a layer of its own, which Back closes.
  await click('Open a.png');
  expect(page()).toContain('Download');
  await push(() => app.env.route.dismiss());
  expect(page()).not.toContain('Download');
  const state = (value: string, error?: string) => ({
    type: 'conversation.message',
    sessionId: session(1),
    data: { id: 'txt_1', conversationId: conversationId(1), state: value, error },
  });
  await push(() => app.events().event(state('running') as never));
  expect(page()).toContain('Working on it');
  await click('Stop message');
  expect(app.log).toContain('cancel message 1 txt_1');
  expect(app.log).not.toContain('stop');
  await push(() => app.events().event(state('failed', 'Text response failed') as never));
  expect(page()).not.toContain('Working on it');
  expect(page()).toContain('Text response failed');
});
test('the signed-in input row answers an open question, and can go back to messages', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  await render(app);
  await click('Start conversation');
  const question = (n: number) => ({
    ...permission(),
    id: `req_0000000000000000000000000${n}`,
    kind: 'input',
    data: { input: { question: `Which shelf ${n}?`, options: [], details: {} } },
  });
  const field = () => labelled<HTMLTextAreaElement>('Message');
  await type('Message', 'half a note');
  await push(() => app.events().event(record(question(2))));
  // Text already being written stays a message.
  expect(page()).not.toContain('Agent asks');
  await type('Message', '');
  expect(page()).toContain('Agent asks: Which shelf 2?');
  expect(field().placeholder).toBe('Answer the agent');
  expect(named('End call')).toBeDefined();
  await type('Message', 'Shelf B');
  await press('Message');
  expect(app.answers.at(-1)).toMatchObject({ outcome: 'answered', text: 'Shelf B' });
  expect(app.sent).toEqual([]);
  await click('Cancel answering');
  expect(field().placeholder).toBe('Message');
  await push(() => app.events().event(record({ ...question(2), state: 'resolved' })));
  await push(() => app.events().event(record(question(3))));
  expect(page()).toContain('Agent asks: Which shelf 3?');
  const log = document.querySelector('[role=log]')!;
  await fire(log, 'drop', 'dataTransfer', transfer([file('a.txt', 'text/plain')]));
  expect(page()).not.toContain('Agent asks');
});
test('an open question is answered by typing, as text or as its one field', async () => {
  const app = fakes();
  app.env.values.set('ovh.tasks', 'false');
  await render(app);
  await click('Start conversation');
  const question = (n: number, details: object) => {
    const base = permission();
    return {
      ...base,
      id: `req_0000000000000000000000000${n}`,
      kind: 'input',
      data: { input: { question: `Which file ${n}?`, options: [], details } },
    };
  };
  await push(() => app.events().event(record(question(2, {}))));
  await click('Waiting for an answer');
  await type('Your answer', 'The second');
  await press('Your answer', true);
  expect(app.answers).toEqual([]);
  app.fail.add('answer');
  await press('Your answer');
  expect(page()).toContain('The answer was not accepted');
  app.fail.clear();
  await click('Send answer');
  expect(app.answers.at(-1)).toMatchObject({ outcome: 'answered', text: 'The second' });
  await push(() => app.events().event(record({ ...question(2, {}), state: 'resolved' })));
  const schema = { properties: { path: { type: 'string' } } };
  await push(() => app.events().event(record(question(3, { requestedSchema: schema }))));
  await type('Your answer', 'src');
  await click('Send answer');
  expect(app.answers.at(-1)).toMatchObject({ content: { path: 'src' } });
  await push(() => app.events().event(record({ ...question(3, {}), state: 'resolved' })));
  await push(() =>
    app.events().event(record(question(4, { requestedSchema: { properties: {} } }))),
  );
  expect(page()).toContain('Answer by voice');
});

test('unsent text comes back after a reload, per conversation, and is never sent by itself', async () => {
  const first = fakes();
  await render(first);
  await click('Release notes');
  await type('Message', 'Half written');
  await click('New conversation');
  await type('Message', 'Other draft');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  const again = fakes();
  await render(again);
  await click('Release notes');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Half written');
  await click('New conversation');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Other draft');
  expect(again.sent).toEqual([]);
  expect(again.log).not.toContain('send 2');
});
test('a draft is removed only after the server accepted the message', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  await type('Message', 'Keep me');
  app.fail.add('send 2');
  await click('Send');
  expect(sessionStorage.getItem('ovh.draft.' + conversationId(2))).toContain('Keep me');
  app.fail.clear();
  await click('Send');
  expect(sessionStorage.getItem('ovh.draft.' + conversationId(2))).toBeNull();
});
test('a message that was on its way at a reload returns as text with a warning, not as a send', async () => {
  const first = fakes();
  await render(first);
  await click('Release notes');
  await type('Message', 'On its way');
  let hold = () => {};
  const held = new Promise<void>((resolve) => (hold = resolve));
  first.ports.api.send = async () => {
    await held;
    throw new Error('late');
  };
  await click('Send');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  const again = fakes();
  await render(again);
  await click('Release notes');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('On its way');
  expect(page()).toContain('may already have been sent');
  expect(again.sent).toEqual([]);
  hold();
});
test('attachments are named after a reload so they can be chosen again, and are not stored', async () => {
  const first = fakes();
  await render(first);
  await click('Release notes');
  await choose('Choose files', [file('a.png', 'image/png')]);
  await type('Message', 'See image');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  const again = fakes();
  await render(again);
  await click('Release notes');
  expect(page()).toContain('Attach again after the reload: a.png');
  expect(document.querySelector('[aria-label=Attachments]')).toBeNull();
  await click('Dismiss attachment reminder');
  expect(page()).not.toContain('Attach again');
});

test('a damaged stored draft is ignored and removed', async () => {
  for (const raw of ['{"text":3}', 'not json']) {
    sessionStorage.setItem('ovh.draft.' + conversationId(2), raw);
    const app = fakes();
    await render(app);
    await click('Release notes');
    expect(labelled<HTMLTextAreaElement>('Message').value).toBe('');
    expect(sessionStorage.getItem('ovh.draft.' + conversationId(2))).toBeNull();
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
  }
});
test('the warning about an uncertain send survives dismissing the attachment note and another reload', async () => {
  sessionStorage.setItem(
    'ovh.draft.' + conversationId(2),
    JSON.stringify({ text: 'cut short', files: ['a.png'], sending: true }),
  );
  for (let round = 0; round < 2; round++) {
    const app = fakes();
    await render(app);
    await click('Release notes');
    expect(page()).toContain('may already have been sent');
    if (round === 0) await click('Dismiss attachment reminder');
    await choose('Choose files', [file('b.png', 'image/png')]);
    expect(page()).toContain('may already have been sent');
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
  }
});
test('an answer draft returns after a reload apart from the message draft', async () => {
  const open = async () => {
    const app = fakes();
    app.auth = 'signed-in';
    await render(app);
    await click('Start conversation');
    await push(() =>
      app.events().event(
        record({
          ...permission(),
          id: 'req_00000000000000000000000002',
          kind: 'input',
          data: { input: { question: 'Which shelf?', options: [], details: {} } },
        }),
      ),
    );
    return app;
  };
  const first = await open();
  await type('Message', 'Shelf B');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  const again = await open();
  expect(page()).toContain('Agent asks: Which shelf?');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Shelf B');
  expect(first.answers).toEqual([]);
  expect(again.answers).toEqual([]);
  expect(again.sent).toEqual([]);
});

for (const text of ['Partial answer', '']) {
  test(`a truncated typed answer shows its limit hint under the answer after history reload (${text || 'empty'})`, async () => {
    const app = fakes();
    const id = 'txt_9' as never;
    app.histories[conversationId(2)] = [
      { ...entry(2, 1, 'user', 'Question'), origin: 'typed', typedMessageId: id },
      ...(text
        ? [{ ...entry(2, 2, 'assistant', text), origin: 'typed' as const, typedMessageId: id }]
        : []),
    ];
    app.states['txt_9'] = {
      id,
      conversationId: conversationId(2),
      input: { text: 'Question' },
      state: 'interrupted',
      response: text,
      finish: 'limit',
    };
    await render(app);
    await push(() => app.events().snapshot(snapshot(2)));
    await click('Release notes');
    if (text) expect(page()).toContain(text);
    expect(page()).toContain('Incomplete answer: the model reached its output limit.');
    const hint = [...document.querySelectorAll('[role=status]')].find((node) =>
      node.textContent.includes('Incomplete answer'),
    );
    expect(hint?.parentElement?.textContent).toContain(text);
  });
}

for (const status of [
  { state: 'completed', finish: 'stop' },
  { state: 'interrupted', error: 'Cancelled by user' },
] as const) {
  test(`typed ${status.state} without output limit shows no incomplete-answer hint`, async () => {
    const app = fakes();
    const id = 'txt_9' as never;
    app.histories[conversationId(2)] = [
      { ...entry(2, 1, 'user', 'Question'), origin: 'typed', typedMessageId: id },
      { ...entry(2, 2, 'assistant', 'Answer'), origin: 'typed', typedMessageId: id },
    ];
    app.states['txt_9'] = {
      id,
      conversationId: conversationId(2),
      input: { text: 'Question' },
      response: 'Answer',
      ...status,
    };
    await render(app);
    await push(() => app.events().snapshot(snapshot(2)));
    await click('Release notes');
    expect(page()).toContain('Answer');
    expect(page()).not.toContain('Incomplete answer');
    if (status.state === 'interrupted') expect(page()).toContain('Cancelled by user');
  });
}

test('a sent typed status is refreshed until the provider acknowledges delivery', async () => {
  const app = fakes();
  const id = 'txt_9' as never;
  app.histories[conversationId(2)] = [
    { ...entry(2, 1, 'user', 'Question'), origin: 'typed', typedMessageId: id },
  ];
  const message = { id, conversationId: conversationId(2), input: { text: 'Question' } };
  app.states['txt_9'] = { ...message, state: 'sent' };
  await render(app);
  await click('Release notes');
  expect(app.log).toContain('message 2 txt_9');
  app.states['txt_9'] = { ...message, state: 'delivered' };
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(1)));
  expect(app.log).toContain('message 2 txt_9');
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(2)));
  expect(app.log).not.toContain('message 2 txt_9');
});

test('on a desktop Enter sends, Shift+Enter adds a line, Cmd or Ctrl with Enter send too', async () => {
  const app = fakes();
  await render(app);
  expect(labelled('Message').getAttribute('enterkeyhint')).toBe('send');
  await type('Message', 'one');
  expect((await enter({ shiftKey: true })).defaultPrevented).toBe(false);
  expect(app.sent).toEqual([]);
  expect((await enter()).defaultPrevented).toBe(true);
  expect(app.sent).toEqual([{ text: 'one' }]);
  await type('Message', 'two');
  await enter({ ctrlKey: true });
  await type('Message', 'three');
  await enter({ metaKey: true });
  expect(app.sent.map((sent) => sent.text)).toEqual(['one', 'two', 'three']);
});

test('on touch Return adds a line and only Cmd or Ctrl with Return, or the arrow, sends', async () => {
  const app = fakes([touchQuery]);
  await render(app);
  expect(labelled('Message').getAttribute('enterkeyhint')).toBe('enter');
  await type('Message', 'one');
  expect((await enter()).defaultPrevented).toBe(false);
  expect((await enter({ shiftKey: true })).defaultPrevented).toBe(false);
  expect(app.sent).toEqual([]);
  expect((await enter({ metaKey: true })).defaultPrevented).toBe(true);
  expect(app.sent).toEqual([{ text: 'one' }]);
  await type('Message', 'two');
  await enter({ ctrlKey: true });
  await type('Message', 'three');
  await click('Send');
  expect(app.sent.map((sent) => sent.text)).toEqual(['one', 'two', 'three']);
});

test('composition and dictated line breaks never send, on a desktop and on touch', async () => {
  for (const queries of [[], [touchQuery]]) {
    const app = fakes(queries);
    await render(app);
    await type('Message', 'に');
    expect((await enter({ isComposing: true })).defaultPrevented).toBe(false);
    expect((await enter({ isComposing: true, metaKey: true })).defaultPrevented).toBe(false);
    // Dictation inserts its line breaks as input, never as a key press.
    await type('Message', 'First line\nSecond line\n\nThird');
    expect(app.sent).toEqual([]);
    await click('Send');
    expect(app.sent).toEqual([{ text: 'First line\nSecond line\n\nThird' }]);
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
  }
});

test('while a reply runs the one key is Send with a draft and Stop without, and a double tap cannot hit Stop', async () => {
  const app = fakes([touchQuery]);
  await render(app);
  await click('Start conversation');
  await push(() =>
    app.events().event(
      spoken({
        ...entry(1, 5, 'user', 'Question'),
        origin: 'typed',
        typedMessageId: 'txt_1' as never,
      }),
    ),
  );
  await push(() =>
    app.events().event({
      type: 'conversation.message',
      sessionId: session(1),
      data: { id: 'txt_1', conversationId: conversationId(1), state: 'running' },
    } as never),
  );
  expect(named('Stop message')).toBeDefined();
  expect(named('Send')).toBeUndefined();
  await type('Message', 'Next thought');
  expect(named('Stop message')).toBeUndefined();
  expect(named('Send')).toBeDefined();
  await enter();
  expect(app.sent.map((sent) => sent.text)).not.toContain('Next thought');
  await click('Send');
  expect(app.sent.map((sent) => sent.text)).toContain('Next thought');
  // The field is empty again, so Stop takes the place, but not for the first moments.
  expect(named('Send')).toBeUndefined();
  await click('Stop message');
  expect(app.log).not.toContain('cancel message 1 txt_1');
  await act(() => Bun.sleep(450));
  await click('Stop message');
  expect(app.log).toContain('cancel message 1 txt_1');
});

test('Clear text empties only the text, keeps files and focus, and Undo brings text and caret back', async () => {
  const app = fakes();
  const timers: Array<() => void> = [];
  const later = app.env.later.bind(app.env);
  app.env.later = (work, milliseconds) => {
    if (milliseconds !== 10_000) return later(work, milliseconds);
    timers.push(work);
    return () => {};
  };
  await render(app);
  const field = labelled<HTMLTextAreaElement>('Message');
  // One line has no clear key; a line break moves the keys into their own row and offers it.
  await type('Message', 'single line');
  expect(named('Clear text')).toBeUndefined();
  const text = 'First line\nSecond line\nThird line';
  await choose('Choose files', [file('a.png', 'image/png')]);
  await type('Message', text);
  field.focus();
  field.setSelectionRange(5, 12);
  await click('Clear text');
  expect(field.value).toBe('');
  expect(labelled('Attachments').querySelectorAll('li')).toHaveLength(1);
  expect(document.activeElement).toBe(field);
  expect(named('Clear text')).toBeUndefined();
  await click('Undo clear');
  expect(field.value).toBe(text);
  expect([field.selectionStart, field.selectionEnd]).toEqual([5, 12]);
  expect(named('Undo clear')).toBeUndefined();
  expect(named('Clear text')).toBeDefined();

  // The undo ends with the next input, with the time, and with a send.
  await click('Clear text');
  expect(named('Undo clear')).toBeDefined();
  await type('Message', 'new');
  expect(named('Undo clear')).toBeUndefined();
  await type('Message', text);
  await click('Clear text');
  expect(named('Undo clear')).toBeDefined();
  await push(() => timers.at(-1)!());
  expect(named('Undo clear')).toBeUndefined();
  expect(field.value).toBe('');
});

/** Holds back every timer that has a delay, so that a test decides when the time is up. */
function heldTimers(app: Fakes) {
  const timers: { work: () => void; milliseconds: number }[] = [];
  const later = app.env.later.bind(app.env);
  app.env.later = (work, milliseconds) => {
    if (!milliseconds) return later(work);
    const timer = { work, milliseconds };
    timers.push(timer);
    return () => void (timers.includes(timer) && timers.splice(timers.indexOf(timer), 1));
  };
  return timers;
}

for (const delayed of [false, true])
  test('a second tap right after Send starts no call, delayed answer: ' + delayed, async () => {
    const app = fakes();
    const answer = Promise.withResolvers<void>();
    const send = app.ports.api.send.bind(app.ports.api);
    app.ports.api.send = async (...args) => {
      if (delayed) await answer.promise;
      return send(...args);
    };
    await render(app);
    await click('Release notes');
    await type('Message', 'Hello');
    await click('Send');
    if (delayed) await push(() => answer.resolve());
    // The send itself selects the conversation; a started call would select it once more.
    const selects = () => app.log.filter((line) => line === 'resume 2').length;
    const before = selects();
    await act(() => Bun.sleep(150));
    await click('Start call');
    expect(selects()).toBe(before);
    expect(named('Start call')!.hasAttribute('disabled')).toBe(false);
    await act(() => Bun.sleep(900));
    await click('Start call');
    expect(selects()).toBe(before + 1);
  });

test('a second tap after Send from the start page starts no call', async () => {
  const app = fakes();
  await render(app);
  await click('New conversation');
  await type('Message', 'Hello');
  await click('Send');
  // The send opened the conversation, so this is another composer than the one that sent.
  const selects = () => app.log.filter((line) => line.startsWith('resume')).length;
  const before = selects();
  await click('Start call');
  expect(selects()).toBe(before);
  await act(() => Bun.sleep(450));
  await click('Start call');
  expect(selects()).toBe(before + 1);
});

test('a send without a connection says so, and a reason from the server stays', async () => {
  const app = fakes();
  let failure: Error = new TypeError('Failed to fetch');
  app.ports.api.send = () => Promise.reject(failure);
  await render(app);
  await click('Release notes');
  await type('Message', 'Hello');
  await click('Send');
  expect(page()).toContain(
    'Not sent. Can’t reach the server. Check your connection and try again.',
  );
  expect(page()).not.toContain('Failed to fetch');
  failure = new Error('This conversation is busy.');
  await click('Send');
  expect(page()).toContain('Not sent. This conversation is busy.');
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Hello');
});

test('Try again under a failed history only reads again and keeps the draft', async () => {
  const app = fakes();
  await render(app);
  app.fail.add('view');
  await click('Release notes');
  expect(page()).toContain('This conversation could not be loaded.');
  await type('Message', 'Still here');
  app.fail.delete('view');
  const before = app.log.length;
  await click('Try again');
  expect(page()).not.toContain('This conversation could not be loaded.');
  expect(named('Try again')).toBeUndefined();
  expect(labelled<HTMLTextAreaElement>('Message').value).toBe('Still here');
  expect(app.log.slice(before)).toEqual(['view']);
});

test('Try again under a failed conversation list only reads again and keeps the entries', async () => {
  const app = fakes();
  const read = app.ports.api.conversations.bind(app.ports.api);
  let broken = false;
  let reads = 0;
  app.ports.api.conversations = (...args) => {
    reads++;
    return broken ? Promise.reject(new Error('offline')) : read(...args);
  };
  await render(app);
  broken = true;
  await push(() => app.env.refreshPage());
  expect(page()).toContain('Conversations could not be loaded.');
  expect(named('Release notes')).toBeDefined();
  broken = false;
  const before = reads;
  await click('Try again');
  expect(reads).toBe(before + 1);
  expect(page()).not.toContain('Conversations could not be loaded.');
  expect(named('Release notes')).toBeDefined();
});

/** Archives the second conversation through its menu, with a server that remembers it. */
async function archived(app: Fakes) {
  const changes: unknown[] = [];
  const state = { broken: false };
  const read = app.ports.api.conversations.bind(app.ports.api);
  const all = (await read()).conversations;
  const hidden = new Set<string>();
  app.ports.api.conversations = async (...args) => {
    const listed = await read(...args);
    return {
      ...listed,
      conversations: listed.conversations.filter((item) => !hidden.has(item.id)),
    };
  };
  app.ports.api.organizeConversation = (id, change) => {
    if (state.broken) return Promise.reject(new Error('offline'));
    changes.push([id, change]);
    if (change.archived) hidden.add(id);
    else hidden.delete(id);
    return Promise.resolve(all.find((item) => item.id === id)!);
  };
  await render(app);
  await push(() =>
    labelled('Options for Release notes').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ),
  );
  await click('Archive conversation');
  return { changes, state };
}

test('Undo beside the archive notice restores the conversation within ten seconds', async () => {
  const app = fakes();
  const timers = heldTimers(app);
  const { changes } = await archived(app);
  expect(page()).toContain('Conversation moved to Archive.');
  expect(named('Release notes')).toBeUndefined();
  expect(timers.map((timer) => timer.milliseconds)).toContain(10_000);
  await click('Undo');
  expect(changes).toEqual([
    [conversationId(2), { archived: true }],
    [conversationId(2), { archived: false }],
  ]);
  expect(named('Release notes')).toBeDefined();
  expect(page()).toContain('Conversation restored.');
  expect(named('Undo')).toBeUndefined();
});

test('the archive Undo ends when the time is up', async () => {
  const app = fakes();
  const timers = heldTimers(app);
  await archived(app);
  await push(() => timers.find((timer) => timer.milliseconds === 10_000)!.work());
  expect(named('Undo')).toBeUndefined();
  expect(page()).toContain('Conversation moved to Archive.');
});

test('a focused archive Undo hands the focus to Archive when the time is up', async () => {
  const app = fakes();
  const timers = heldTimers(app);
  await archived(app);
  named('Undo')!.focus();
  await push(() => timers.find((timer) => timer.milliseconds === 10_000)!.work());
  expect(document.activeElement).toBe(named('Archive')!);
});

test('a failed archive Undo is reported', async () => {
  const app = fakes();
  heldTimers(app);
  const { state } = await archived(app);
  state.broken = true;
  await click('Undo');
  expect(page()).toContain('Could not restore this conversation. Open Archive to try again.');
});

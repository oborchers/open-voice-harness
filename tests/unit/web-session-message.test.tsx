import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { TranscriptEntry, TranscriptToolEvent } from '@ovh/core/contracts';
import { entry, fakes, permission, record, snapshot, spoken, type Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
  sessionStorage.clear();
});

async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}

async function start(): Promise<Fakes> {
  const app = fakes();
  document.body.innerHTML = '<div id="root"></div>';
  await push(() => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
  });
  const button = [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === 'Start conversation',
  )!;
  await push(() => button.click());
  await push(() => app.events().snapshot(snapshot(1)));
  return app;
}

const messages = () => [...document.querySelectorAll<HTMLElement>('[data-session-message]')];

function notice(sequence: number, extra: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    ...entry(
      1,
      sequence,
      'agent',
      '**Ready.** The [packing list](https://example.test/list) is done.',
    ),
    messageId: parseId('msg', `msg_${String(sequence).padStart(26, '0')}`),
    sender: 'planner',
    ...extra,
  };
}

test('a message from outside is one folded line with sender, start of the text and time', async () => {
  const app = await start();
  await push(() => app.events().event(spoken(notice(1, { hearing: 'heard' }))));
  await push(() => app.events().event(spoken(notice(2))));
  const [heard, unheard] = messages() as HTMLDetailsElement[];
  expect([heard!.tagName, heard!.open, unheard!.tagName, unheard!.open]).toEqual([
    'DETAILS',
    false,
    'DETAILS',
    false,
  ]);
  const line = heard!.querySelector('summary')!.textContent;
  expect(line).toContain('Message from planner');
  expect(line).toContain('Ready. The packing list is done.');
  expect(line).toMatch(/\d{1,2}:\d{2}/);
  expect(heard!.id).toBe('transcript-1');
});

test('an open question stays unfolded until it is answered', async () => {
  const app = await start();
  const request = { ...permission(), kind: 'input' };
  await push(() => {
    app.events().event(record(request));
    app
      .events()
      .event(spoken(notice(1, { requestId: parseId('req', request.id), text: 'Which list?' })));
  });
  expect(messages()[0]!.tagName).toBe('DIV');
  expect(messages()[0]!.textContent).toContain('Message from planner');
  expect(messages()[0]!.textContent).toContain('Which list?');
  await push(() => app.events().event(record({ ...request, state: 'answered' })));
  expect(messages()[0]!.tagName).toBe('DETAILS');
  expect((messages()[0] as HTMLDetailsElement).open).toBe(false);
});

test('a reply names the reported sender and keeps the server, else names the server', async () => {
  const app = await start();
  const reply = (sequence: number, extra: Partial<TranscriptToolEvent>) =>
    spoken({
      ...entry(1, sequence, 'agent', 'All set.'),
      toolEvent: {
        kind: 'task_reply',
        state: 'completed',
        source: 'relay',
        tool: 'send_to_session',
        ...extra,
      },
    });
  await push(() => {
    app.events().event(reply(1, { sender: 'planner' }));
    app.events().event(reply(2, {}));
  });
  expect(messages().map((node) => node.querySelector('summary span span')?.textContent)).toEqual([
    'Message from planner',
    'Message from relay',
  ]);
  expect(messages().map((node) => node.id)).toEqual(['result-1', 'result-2']);
  // A reported name is a claim, so the opened message says which server made it.
  expect(messages()[0]!.querySelector(':scope > div')?.textContent).toContain('relay');
});

test('unfolding a message brings it into view and folding it moves nothing', async () => {
  const app = await start();
  await push(() => app.events().event(spoken(notice(1))));
  const message = messages()[0] as HTMLDetailsElement;
  let scrolls = 0;
  message.scrollIntoView = () => {
    scrolls++;
  };
  const toggle = async (open: boolean) => {
    await push(() => {
      message.open = open;
      message.dispatchEvent(new Event('toggle'));
    });
  };
  await toggle(true);
  expect(scrolls).toBeGreaterThan(0);
  const unfolded = scrolls;
  await toggle(false);
  expect(scrolls).toBe(unfolded);
});

test('a topic shows while a message is folded and its sentence comes before the text', async () => {
  const app = await start();
  const topic = 'Kitchen renovation';
  const context = 'The floor tiles are ordered.';
  await push(() => app.events().event(spoken(notice(1, { topic, context }))));
  await push(() => app.events().event(spoken(notice(2))));
  const [named, plain] = messages();
  expect(named!.querySelector('summary [data-topic]')?.textContent).toBe(topic);
  const body = named!.querySelector(':scope > div')!.textContent;
  expect(body.indexOf(context)).toBe(0);
  expect(body).toContain('packing list');
  expect(plain!.querySelector('[data-topic],[data-context]')).toBeNull();
});

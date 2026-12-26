import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { TranscriptToolEvent } from '@ovh/core/contracts';
import { entry, fakes, snapshot, spoken, type Fakes } from './web-fakes';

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

const rows = () => [...document.querySelectorAll<HTMLDetailsElement>('[role="log"] details')];

test('a loaded skill opens to its short description, a plain call to its details', async () => {
  const app = await start();
  const skill = { name: 'packing-list', summary: 'Lists every box.' };
  const result = (sequence: number, event: Omit<TranscriptToolEvent, 'kind'>) =>
    spoken({ ...entry(1, sequence, 'agent', ''), toolEvent: { kind: 'tool_result', ...event } });
  await push(() => {
    app.events().event(result(1, { tool: 'read', state: 'completed', skill }));
    app.events().event(result(2, { tool: 'glob', state: 'failed', source: 'Runtime' }));
  });
  const [loaded, failed] = rows();
  expect(loaded!.querySelector('summary')!.textContent).toContain('Loaded skill packing-list');
  expect(loaded!.textContent).toContain(skill.summary);
  expect(failed!.querySelector('summary')!.textContent).toContain('Failed');
  expect(failed!.textContent).toContain('No details recorded.');

  let scrolls = 0;
  loaded!.scrollIntoView = () => {
    scrolls++;
  };
  for (const open of [true, false])
    await push(() => {
      loaded!.open = open;
      loaded!.dispatchEvent(new Event('toggle'));
    });
  expect(scrolls).toBeGreaterThan(0);
});

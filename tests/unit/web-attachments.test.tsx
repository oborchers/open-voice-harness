import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { conversationId, entry, fakes, spoken } from './web-fakes';
import type { TranscriptAttachment } from '@ovh/core/contracts';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
afterEach(async () => {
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
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}

const reference = `/v1/conversations/${conversationId(1)}/attachments/upl_${'1'.repeat(26)}`;

/** A conversation whose tool result returned these entries. */
async function returned(attachments: TranscriptAttachment[]) {
  const app = fakes();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  await push(() =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Start conversation')!
      .click(),
  );
  await push(() =>
    app.events().event(
      spoken({
        ...entry(1, 3, 'agent', ''),
        toolEvent: { kind: 'tool_result', tool: 'capture', state: 'completed' },
        attachments,
      }),
    ),
  );
}
const shown = () => document.querySelector('[aria-label="Attached"]');

test('a returned picture opens large with a download and closes again', async () => {
  await returned([{ kind: 'image', reference, name: 'image.png' }]);
  await push(() => document.querySelector<HTMLElement>('[aria-label="Open image.png"]')!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('a')!.getAttribute('href')).toBe(reference);
  expect(dialog.querySelector('img')!.getAttribute('src')).toBe(reference);
  await push(() =>
    [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close')!.click(),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('a returned picture that fails to load says so', async () => {
  await returned([{ kind: 'image', reference }]);
  await push(() => shown()!.querySelector('img')!.dispatchEvent(new Event('error')));
  expect(shown()!.textContent).toContain('This image cannot be displayed.');
});

test('a result shows why an image is missing and leaves other files to the file list', async () => {
  await returned([
    { kind: 'file', reference: 'ovh:unshown/1', problem: 'Image not shown: too large.' },
    { kind: 'file', reference: reference.replace(/1$/, '2'), name: 'report.wav' },
    { kind: 'image', reference: 'https://example.test/a.png', name: 'remote.png' },
  ]);
  expect(shown()!.textContent).toContain('Image not shown: too large.');
  expect(shown()!.textContent).not.toContain('report.wav');
  expect(shown()!.querySelector('img')).toBeNull();
  expect(shown()!.querySelector('a')!.getAttribute('href')).toBeNull();
});

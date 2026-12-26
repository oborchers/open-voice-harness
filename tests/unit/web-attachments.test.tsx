import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { conversationId, entry, fakes, spoken } from './web-fakes';
import { parseId } from '@ovh/core/contracts';
import type { TranscriptAttachment, TranscriptEntry } from '@ovh/core/contracts';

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
function returned(attachments: TranscriptAttachment[]) {
  return received({
    ...entry(1, 3, 'agent', ''),
    toolEvent: { kind: 'tool_result', tool: 'capture', state: 'completed' },
    attachments,
  });
}

async function received(value: TranscriptEntry) {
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
  await push(() => app.events().event(spoken(value)));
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

test('a message with files names its sender and shows a picture and a download', async () => {
  const pdf = reference.replace(/1+$/, '2'.repeat(26));
  await received({
    ...entry(1, 3, 'agent', 'The chart and its report.'),
    messageId: parseId('msg', 'msg_00000000000000000000000001'),
    sender: 'report-agent',
    attachments: [
      { kind: 'image', reference, name: 'chart.png' },
      { kind: 'file', reference: pdf, name: 'report.pdf' },
    ],
  });
  expect(document.body.textContent).toContain('Message from report-agent');
  expect(document.body.textContent).toContain('The chart and its report.');
  // The files stay in view while the message is folded.
  expect(shown()!.closest('details')).toBeNull();
  expect(shown()!.querySelector('button[aria-label="Open chart.png"]')).not.toBeNull();
  const download = shown()!.querySelector('a[download="report.pdf"]');
  expect(download?.getAttribute('href')).toBe(pdf);
});

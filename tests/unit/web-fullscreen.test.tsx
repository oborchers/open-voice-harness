import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { CallStatus } from '@ovh/core/contracts';
import { conversationId, fakes } from './web-fakes';
import type { Fakes } from './web-fakes';
import { narrowQuery } from '../../apps/web/platform/browser';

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
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
const label = (node: Element) => node.getAttribute('aria-label') ?? node.textContent.trim();
const header = () => document.querySelector('main > header')!;
const page = () => document.querySelector('section[aria-label="Full screen call"]');
const key = (name: string) =>
  [...page()!.querySelectorAll('button')].find((button) => label(button) === name)!;
const entry = () =>
  [...header().querySelectorAll('button')].find((button) => label(button) === 'Full screen call');

test('the full screen call shares the call, keeps the key order and closes by every way back', async () => {
  const app = fakes([narrowQuery]);
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  expect(entry()).toBeUndefined();
  await push(() =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Start conversation')!
      .click(),
  );
  call = {
    id: 'local',
    conversationId: conversationId(1),
    title: 'Release notes',
    state: 'ready',
    durationSeconds: 10,
  };
  await push(app.env.tick);
  expect(page()).toBeNull();
  await push(() => app.playing(true));
  await push(() => entry()!.click());
  const names = [...page()!.querySelectorAll('[role=group] button')].map(label);
  expect(names).toEqual(['Mute microphone', 'Turn sound off', 'Interrupt', 'End call']);
  expect(page()!.textContent).toContain('Assistant speaking');
  expect(document.activeElement).toBe(key('Back to conversation'));
  // The workspace is out of reach while the page is open.
  expect(document.querySelector('main')!.closest('[inert]')).not.toBeNull();

  await push(() => key('Mute microphone').click());
  expect(page()!.textContent).toContain('Microphone muted');
  // Told to a screen reader only, and the line keeps its room.
  expect(page()!.querySelector('[role=status] .sr-only')?.textContent).toBe(', Microphone muted');
  // With nothing but the keys to say, the status line stays empty at its height.
  await push(() => app.playing(false));
  expect(page()!.querySelector('[role=status] [aria-hidden]:not(i)')).not.toBeNull();
  expect(page()!.querySelector('[role=status] > .sr-only')?.textContent).toBe('Microphone muted');
  await push(() => app.playing(true));
  await push(() => key('Unmute microphone').click());
  await push(() => key('Interrupt').click());
  await push(() => key('Turn sound off').click());
  expect(key('Turn sound on')).toBeDefined();

  await push(() =>
    page()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(page()).toBeNull();
  expect(document.querySelector('section[aria-label="Current call"]')).not.toBeNull();
  await push(() => entry()!.click());
  await push(() => key('Back to conversation').click());
  expect(page()).toBeNull();

  // Ending from here ends the call and the page goes with it.
  await push(() => entry()!.click());
  await push(() => key('End call').click());
  expect(app.log).toContain('finish');
  call = null;
  await push(app.env.tick);
  expect(page()).toBeNull();
  expect(entry()).toBeUndefined();
});

test('the full screen call names a call on another device and keeps a failed end visible', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  const call: CallStatus['call'] = {
    id: 'original',
    conversationId: conversationId(2),
    title: 'Sample call',
    device: 'iPhone',
    state: 'ready',
    durationSeconds: 15,
  };
  app.ports.api.callStatus = () => Promise.resolve({ call });
  app.ports.api.endDisplayedCall = () => Promise.reject(new Error('Lost response'));
  await render(app);
  await push(() => entry()!.click());
  expect(page()!.textContent).toContain('iPhone');
  expect(page()!.textContent).toContain('In another conversation');
  expect(key('Mute microphone').hasAttribute('disabled')).toBe(true);
  expect(page()!.querySelector('[role=alert]')).toBeNull();
  await push(() => key('End call').click());
  expect(page()!.querySelector('[role=alert]')?.textContent).toContain(
    'Could not confirm that the call ended.',
  );
});

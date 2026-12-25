import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { UpdateNotice } from '@ovh/core/contracts';
import { fakes } from './web-fakes';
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
  await close();
});

async function settle() {
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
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
const banner = () => document.querySelector('aside[aria-label="Update"]');
async function click(name: string) {
  const control = [...document.querySelectorAll('button')].find(
    (button) => (button.getAttribute('aria-label') ?? button.textContent.trim()) === name,
  )!;
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  await settle();
}
const release = (availableVersion: string): UpdateNotice => ({
  availableVersion,
  releaseNotesUrl: `https://example.test/releases/v${availableVersion}`,
  command: 'ovh update',
});
function app(notice: () => UpdateNotice) {
  const value = fakes();
  value.ports.api.updateNotice = () => Promise.resolve(notice());
  return value;
}

test('a newer release shows until dismissed, and the next one shows again', async () => {
  let notice = release('0.10.0');
  const value = app(() => notice);
  await render(value);
  expect(banner()?.textContent).toContain('OVH 0.10.0 is available');
  expect(banner()?.textContent).toContain('Run on the computer that runs OVH');
  expect(banner()?.querySelector('code')?.textContent).toBe('ovh update');
  expect(banner()?.querySelector('a')?.getAttribute('href')).toBe(notice.releaseNotesUrl);
  await click('Copy update command');
  expect(value.env.values.get('clipboard')).toBe('ovh update');
  expect(banner()?.textContent).toContain('Copied');

  await click('Dismiss update notice');
  expect(banner()).toBeNull();
  await render(value);
  expect(banner()).toBeNull();

  notice = release('0.11.0');
  await render(value);
  expect(banner()?.textContent).toContain('OVH 0.11.0 is available');
});

test('a blocked copy is said, and an unknown installation gets no command', async () => {
  const value = app(() => release('0.10.0'));
  value.env.copy = () => Promise.reject(new Error('blocked'));
  await render(value);
  await click('Copy update command');
  expect(banner()?.querySelector('[role=alert]')?.textContent).toContain('Copying was blocked');

  await render(app(() => ({ availableVersion: '0.10.0' })));
  expect(banner()?.querySelector('code')).toBeNull();
  expect(banner()?.textContent).toContain('the way you installed it');
});

test('nothing shows without a newer release or once a call starts', async () => {
  await render(app(() => ({})));
  expect(banner()).toBeNull();

  const value = app(() => release('0.10.0'));
  await render(value);
  expect(banner()).not.toBeNull();
  await click('Start conversation');
  expect(banner()).toBeNull();
});

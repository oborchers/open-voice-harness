import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { fakes } from './web-fakes';
import { SettingSelect } from '../../apps/web/ui/setting-select';

const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
beforeAll(registerDom);
afterAll(unregisterDom);
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function render(disabled: boolean, changes: string[]) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    root.render(
      <SettingSelect
        label="Voice provider"
        value="a"
        options={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ]}
        change={(value) => changes.push(value)}
        disabled={disabled}
      />,
    );
    await Promise.resolve();
  });
  return document.querySelector<HTMLButtonElement>('[aria-label="Voice provider"]')!;
}

test('a busy select stays focusable and cannot open or change', async () => {
  const changes: string[] = [];
  const trigger = await render(true, changes);
  expect(trigger.disabled).toBe(false);
  expect(trigger.getAttribute('aria-disabled')).toBe('true');
  trigger.focus();
  expect(document.activeElement).toBe(trigger);
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }));
    trigger.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
    trigger.click();
    await Promise.resolve();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('[role=listbox]')).toBeNull();
  expect(changes).toEqual([]);
});

test('a select without choices stays natively disabled', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    root.render(
      <SettingSelect label="Voice provider" value="" options={[]} change={() => {}} disabled />,
    );
    await Promise.resolve();
  });
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Voice provider"]')!;
  expect(trigger.disabled).toBe(true);
});

test('an idle select is not marked disabled', async () => {
  const trigger = await render(false, []);
  expect(trigger.hasAttribute('aria-disabled')).toBe(false);
});

test('busy closes an open list and it stays closed afterwards', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const element = (disabled: boolean) => (
    <SettingSelect
      label="Voice provider"
      value="a"
      options={[
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ]}
      change={() => {}}
      disabled={disabled}
    />
  );
  let root!: ReturnType<typeof mountApp>;
  await act(async () => {
    root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    root.render(element(false));
    await Promise.resolve();
  });
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Voice provider"]')!;
  trigger.focus();
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await act(async () => {
    root.render(element(true));
    await Promise.resolve();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  await act(async () => {
    root.render(element(false));
    await Promise.resolve();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('[role=listbox]')).toBeNull();
});

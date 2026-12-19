import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { AdapterSettingValue, LiveAdapterDescriptor } from '@ovh/core/contracts';
import { fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { AdapterSetting } = await import('../../apps/web/ui/adapter-setting');

type Field = LiveAdapterDescriptor['settings'][number];
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function render(
  field: Field,
  value: AdapterSettingValue | undefined,
  options: { callLanguage?: string; changes?: (AdapterSettingValue | undefined)[] } = {},
) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    root.render(
      <AdapterSetting
        field={field}
        value={value}
        disabled={false}
        callLanguage={options.callLanguage}
        change={(next) => options.changes?.push(next)}
      />,
    );
    await Promise.resolve();
  });
}

const listed = () =>
  [...document.querySelectorAll('datalist option')].map((option) => [
    option.getAttribute('value'),
    option.getAttribute('label'),
  ]);

const voiceField = {
  key: 'voice',
  label: 'Voice',
  kind: 'choice',
  writable: 'browser',
  customChoice: true,
  options: [
    { value: 'alloy', label: 'Alloy' },
    { value: 'halo', label: 'Halo', language: 'en', accent: 'British' },
    { value: 'nuri', label: 'Nuri', language: 'de' },
    { value: 'juni', label: 'Juni', language: 'de' },
  ],
} as Field;

test('a custom voice list puts the call language first and names the accent', async () => {
  await render(voiceField, 'nuri', { callLanguage: 'de' });
  expect(listed()).toEqual([
    ['nuri', 'Nuri'],
    ['juni', 'Juni'],
    ['halo', 'Halo · British'],
    ['alloy', 'Alloy'],
  ]);
  expect(document.querySelector<HTMLInputElement>('input')!.value).toBe('nuri');
});

test('another custom choice keeps its own order and labels', async () => {
  const model = {
    key: 'model',
    label: 'Live model',
    kind: 'choice',
    writable: 'browser',
    customChoice: true,
    options: [
      { value: 'b-model', label: 'B', language: 'en', accent: 'X' },
      { value: 'a-model', label: 'A' },
    ],
  } as Field;
  await render(model, 'a-model', { callLanguage: 'de' });
  expect(listed()).toEqual([
    ['b-model', 'B'],
    ['a-model', 'A'],
  ]);
});

test('a custom choice without options lists nothing', async () => {
  await render({ ...voiceField, options: undefined } as unknown as Field, undefined);
  expect(listed()).toEqual([]);
});

test('a fixed choice shows its current value even when the list does not name it', async () => {
  const transport = {
    key: 'transport',
    label: 'Transport',
    kind: 'choice',
    writable: 'browser',
    options: [
      { value: 'webrtc', label: 'WebRTC' },
      { value: 'websocket', label: 'WebSocket' },
    ],
  } as Field;
  await render(transport, 'legacy');
  expect(document.querySelector('[aria-label="Transport"]')!.textContent).toBe('legacy');
});

test('a choice with one option names it and says it is the only one', async () => {
  const only = {
    key: 'transport',
    label: 'Transport',
    kind: 'choice',
    writable: 'browser',
    options: [{ value: 'websocket', label: 'WebSocket' }],
  } as Field;
  await render(only, 'websocket');
  expect(document.body.textContent).toContain('Only option for this provider');
});

test('a boolean saves its new state and a number saves in its own unit', async () => {
  const changes: (AdapterSettingValue | undefined)[] = [];
  const flag = { key: 'flag', label: 'Flag', kind: 'boolean', writable: 'browser' } as Field;
  await render(flag, false, { changes });
  await act(async () => {
    document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await Promise.resolve();
  });
  expect(changes).toEqual([true]);
  const budget = {
    key: 'maxSessionSeconds',
    label: 'Voice time budget',
    kind: 'integer',
    writable: 'browser',
    unit: 'min',
    displayScale: 60,
  } as Field;
  await render(budget, 600, { changes });
  const input = document.querySelector<HTMLInputElement>('input')!;
  expect(input.value).toBe('10');
  await act(async () => {
    input.value = '20';
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    input.blur();
    await Promise.resolve();
  });
  expect(changes.at(-1)).toBe(1200);
});

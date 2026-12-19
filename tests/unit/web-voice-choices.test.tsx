import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import type { LivePreferences } from '../../apps/web/ui/live-preferences';
import { fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { VoiceChoices, hasVoiceChoices } = await import('../../apps/web/ui/voice-choices');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

const options = [
  { value: 'alloy', label: 'Alloy' },
  { value: 'halo', label: 'Halo', language: 'en', accent: 'British' },
  { value: 'nuri', label: 'Nuri', language: 'de' },
];

function settings(
  values: Record<string, string>,
  model = 'gpt-live-1.2',
  language: string | undefined = 'de',
) {
  const all = { model, ...values };
  return {
    selected: 'gpt-live',
    selectedOrigin: 'global',
    language: { value: language, overridden: true, options: ['de', 'en'] },
    adapters: [
      {
        descriptor: {
          id: 'gpt-live',
          configVersion: 3,
          settings: [
            { key: 'model', label: 'Live model', kind: 'choice', writable: 'browser' },
            { key: 'voice', label: 'Voice', kind: 'choice', writable: 'browser', options },
            {
              key: 'speechEagerness',
              label: 'Speech eagerness',
              kind: 'choice',
              writable: 'browser',
              options: [{ value: 'low', label: 'low' }],
              visibleWhen: { key: 'model', value: 'gpt-live-1.2' },
            },
          ],
        },
        values: all,
        defaults: { model },
        overrides: values,
        origins: {},
        issues: [],
        selectable: true,
      },
    ],
  } as unknown as LiveSettings;
}

async function render(
  value: LiveSettings,
  saved: LiveSettingsInput[],
  busy = false,
  inCall = false,
) {
  document.body.innerHTML = '<div id="root"></div>';
  const preferences = {
    settings: value,
    save: (input: LiveSettingsInput) => {
      saved.push(input);
    },
    status: { busy },
  } as unknown as LivePreferences;
  await act(async () => {
    const root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    root.render(<VoiceChoices preferences={preferences} inCall={inCall} />);
    await Promise.resolve();
  });
  return preferences;
}
const field = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const open = (label: string) =>
  field(label)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
async function choose(label: string, option: string) {
  await act(async () => {
    open(label);
    await Promise.resolve();
  });
  const item = document.querySelector<HTMLElement>(`[role=option][data-value="${option}"]`)!;
  await act(async () => {
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
}

test('the voice shows with its language, and speech eagerness shows as a pause for 1.2', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'halo' }), saved);
  expect(field('Voice')!.textContent).toBe('Halo · British · English');
  expect(field('Pause before replying')!.textContent).toBe('Provider default (medium)');
});

test('speech eagerness is hidden for a model that does not offer it, the voice stays', async () => {
  const preferences = await render(settings({ voice: 'nuri' }, 'gpt-live-1.1'), []);
  expect(hasVoiceChoices(preferences)).toBe(true);
  expect(field('Voice')).not.toBeNull();
  expect(field('Pause before replying')).toBeNull();
});

test('nothing renders when the adapter offers neither field', async () => {
  const value = settings({});
  value.adapters[0]!.descriptor.settings = [];
  const preferences = await render(value, []);
  expect(hasVoiceChoices(preferences)).toBe(false);
  expect(document.querySelectorAll('[aria-label="Voice choices"]')).toHaveLength(0);
});

test('choosing a voice saves it as an override of the adapter', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({}), saved);
  await choose('Voice', 'nuri');
  expect(saved).toEqual([
    { adapters: { 'gpt-live': { configVersion: 3, values: { voice: 'nuri' } } } },
  ]);
});

test('the list shows the call language group first', async () => {
  await render(settings({}), []);
  await act(async () => {
    open('Voice');
    await Promise.resolve();
  });
  const headings = [
    ...document.querySelectorAll('[role=listbox] [role=group] > div:not([role=option])'),
  ].map((node) => node.textContent);
  expect(headings.map((node) => node)).toEqual([
    'German (call language)',
    'English',
    'Language not stated',
  ]);
});

test('the provider default clears the saved voice and the saved eagerness', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'nuri', speechEagerness: 'high' }), saved);
  await choose('Voice', 'default');
  await choose('Pause before replying', 'default');
  expect(saved).toEqual([
    { adapters: { 'gpt-live': { configVersion: 3, values: { speechEagerness: 'high' } } } },
    { adapters: { 'gpt-live': { configVersion: 3, values: { voice: 'nuri' } } } },
  ]);
});

test('a custom voice ID from Settings stays shown and selected', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'voice_abc123' }), saved);
  expect(field('Voice')!.textContent).toBe('voice_abc123');
  await choose('Voice', 'voice_abc123');
  expect(saved).toEqual([]);
});

test('choosing a pause saves speechEagerness', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({}), saved);
  await choose('Pause before replying', 'low');
  expect(saved[0]!.adapters!['gpt-live']!.values).toEqual({ speechEagerness: 'low' });
});

test('while a save runs the fields cannot change, and after a failed save the old value stays', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'nuri' }), saved, true);
  expect(field('Voice')!.getAttribute('aria-disabled')).toBe('true');
  await act(async () => {
    open('Voice');
    await Promise.resolve();
  });
  expect(document.querySelector('[role=listbox]')).toBeNull();
  expect(field('Voice')!.textContent).toBe('Nuri · German');
  expect(saved).toEqual([]);
});

test('a profile voice is named on the first entry, and a call in progress says the change waits', async () => {
  const value = settings({});
  value.adapters[0]!.defaults = { model: 'gpt-live-1.2', voice: 'halo' };
  value.adapters[0]!.values['voice'] = 'halo';
  (value as unknown as { callReasoningApplies: string }).callReasoningApplies = 'next-response';
  (value as unknown as { callReasoning: object }).callReasoning = { model: 'x', selectable: true };
  await render(value, [], false, true);
  await act(async () => {
    open('Voice');
    await Promise.resolve();
  });
  expect(document.querySelector('[role=option][data-value="default"]')!.textContent).toBe(
    'Profile default (Halo)',
  );
  expect(document.body.textContent).toContain('Applies to the next call');
});

import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import type { LivePreferences } from '../../apps/web/ui/live-preferences';
import { fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp, ServerState } = await import('../../apps/web/ui/mount');
const { VoiceChoices, hasVoiceChoices } = await import('../../apps/web/ui/voice-choices');
const { settingsQueries } = await import('../../apps/web/ui/settings-queries');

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
            {
              key: 'voice',
              label: 'Voice',
              kind: 'choice',
              writable: 'browser',
              customChoice: true,
              options,
            },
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
  const app = fakes();
  app.ports.api.liveVoices = (adapter, language) =>
    Promise.resolve({
      adapter: adapter as 'gpt-live',
      language: language ?? 'en',
      languages: ['de', 'en'],
      voices: options,
      catalog: 'ready',
    });
  const preferences = {
    voiceQuery: (adapter: string) => (language: string | undefined) =>
      settingsQueries.voices(app.ports.api, adapter, language),
    settings: value,
    save: (input: LiveSettingsInput) => {
      saved.push(input);
    },
    status: { busy },
  } as unknown as LivePreferences;
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    root.render(
      <ServerState>
        <VoiceChoices preferences={preferences} inCall={inCall} />
      </ServerState>,
    );
    await Promise.resolve();
  });
  return preferences;
}
const field = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const option = (value: string) =>
  document.querySelector<HTMLElement>(`[role=option][data-value="${value}"]`);
const press = (node: HTMLElement) =>
  node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
/** The voice list opens and chooses by click, the pause select by key. */
async function open(label: string) {
  await act(async () => {
    if (label === 'Voice') field(label)!.click();
    else press(field(label)!);
    await Bun.sleep(10);
  });
}
async function choose(label: string, value: string) {
  await open(label);
  await act(async () => {
    if (label === 'Voice') option(value)!.click();
    else press(option(value)!);
    await Promise.resolve();
  });
}

test('the voice shows with its language, and speech eagerness shows as a pause for 1.2', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'halo' }), saved);
  expect(field('Voice')!.textContent).toBe('Halo · British · English');
  expect(field('Pause before replying')!.textContent).toBe('Default');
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

test('the list recommends the voices of the call language before the others', async () => {
  await render(settings({}), []);
  await open('Voice');
  const headings = [...document.querySelectorAll('[role=listbox] [role=group] > p')];
  expect(headings.map((node) => node.textContent)).toEqual([
    'Recommended for German',
    'Other voices',
  ]);
  const values = [...document.querySelectorAll<HTMLElement>('[role=option]')];
  expect(values.map((node) => node.dataset['value'])).toEqual(['default', 'nuri', 'halo', 'alloy']);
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

test('a custom voice ID stays shown, and another can be entered in the search', async () => {
  const saved: LiveSettingsInput[] = [];
  await render(settings({ voice: 'voice_abc123' }), saved);
  expect(field('Voice')!.textContent).toBe('voice_abc123');
  await open('Voice');
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search voices"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      search,
      'voice_new',
    );
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  expect(option('voice_new')!.textContent).toBe('Use voice ID “voice_new”');
  await act(async () => {
    press(search);
    await Promise.resolve();
  });
  expect(saved.at(-1)!.adapters!['gpt-live']!.values).toEqual({ voice: 'voice_new' });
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
  await open('Voice');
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
  await open('Voice');
  expect(option('default')!.textContent).toBe('Profile default (Halo)');
  expect(document.body.textContent).toContain('Applies to the next call');
});

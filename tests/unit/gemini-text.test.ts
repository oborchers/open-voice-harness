import { expect, test } from 'bun:test';
import { modelTools, sdkModelProvider } from '@ovh/live';
import { modelMessages } from '../../packages/live/src/model-messages';
import { fitsTextProvider } from '../../packages/live/src/model-connection-settings';
import { modelPrice } from '../../packages/live/src/model-pricing';
import { pickerSelection } from '../../apps/web/ui/text-model-picker';
import type { ModelConfig } from '@ovh/core/contracts';
import { modelTurn } from '../model-turn';

const google: ModelConfig = { adapter: 'google', model: 'gemini-helium' };

test('Gemini has no OpenAI API variant', () => {
  expect(() =>
    sdkModelProvider({
      config: { ...google, api: 'responses' },
      http: () => Promise.reject(new Error('No unit network')),
      key: () => Promise.resolve('fixture'),
    }),
  ).toThrow('OpenAI API selection');
  expect(Object.keys(modelTools(modelTurn().tools))).toEqual(['effect']);
});

test('Gemini receives audio and video attachments as files', () => {
  for (const mediaType of ['audio/flac', 'video/mp4']) {
    const source = {
      attachment: { id: 'upl_1', kind: 'file', name: 'clip', mediaType, size: 3 },
      external: {},
      load: () => 'YWJj',
    } as never;
    const [, message] = modelMessages(modelTurn(), 'google', false, [source]);
    expect(JSON.stringify(message)).toContain(`"mediaType":"${mediaType}"`);
  }
});

test('Gemini list prices have cache reads and no long-context tier', () => {
  // 500,000 fresh, 500,000 cached and 1,000,000 output tokens on Carbon.
  expect(modelPrice('gemini-4-carbon', 1_000_000, 1_000_000, 500_000)?.usd).toBeCloseTo(22.1, 10);
  expect(modelPrice('gemini-4-neon', 1_000_000, 0)?.usd).toBeCloseTo(3, 10);
});

test('a saved choice applies only to the provider it was made for', () => {
  const openai: ModelConfig = { adapter: 'openai', model: 'gpt-6-luna' };
  expect(fitsTextProvider(google, { model: 'gpt-6-luna' })).toBe(false);
  expect(fitsTextProvider(openai, { model: 'gemini-helium' })).toBe(false);
  expect(fitsTextProvider(google, { effort: 'max' })).toBe(false);
  expect(fitsTextProvider(openai, { effort: 'minimal' })).toBe(false);
  expect(fitsTextProvider(google, { effort: 'minimal' })).toBe(true);
  // A compatible dispatcher defines its own efforts.
  expect(fitsTextProvider({ adapter: 'openai-compatible', model: 'x' }, { effort: 'deep' })).toBe(
    true,
  );
});

test('the picker lists the Gemini text models of the voice key with their efforts', () => {
  const choices = [
    { model: 'gemini-helium', label: 'Gemini Helium', efforts: ['minimal'], defaultEffort: 'high' },
  ];
  const selection = pickerSelection({
    settings: {
      selected: 'gemini-live',
      adapters: [],
      typedInput: { direct: false, model: 'gemini-helium', selectable: true },
      modelRoles: { typed: { source: 'live-adapter', model: 'gemini-helium', choices } },
    },
    textChoice: {},
  } as never);
  expect(selection.options).toEqual([{ model: 'gemini-helium', label: 'Gemini Helium' }]);
  expect(selection.efforts).toEqual(['minimal']);
  expect(selection.defaultEffort).toBe('high');
});

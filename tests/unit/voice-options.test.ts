import { expect, test } from 'bun:test';
import {
  baseLanguage,
  eagernessChoices,
  listLanguage,
  voiceGroups,
  voiceSummary,
} from '../../apps/web/ui/voice-options';

const voices = [
  { value: 'alloy', label: 'Alloy' },
  { value: 'halo', label: 'Halo', language: 'en', accent: 'British' },
  { value: 'nuri', label: 'Nuri', language: 'de' },
  { value: 'bailin', label: 'Bailin', language: 'cmn' },
  { value: 'juni', label: 'Juni', language: 'de' },
  { value: 'brise', label: 'Brise', language: 'fr' },
];

const ids = (list: { value: string }[]) => list.map((voice) => voice.value);

test('voices of the language are recommended, the others follow by language name', () => {
  const { recommended, others } = voiceGroups(voices, 'de');
  expect(ids(recommended)).toEqual(['nuri', 'juni']);
  expect(ids(others)).toEqual(['bailin', 'halo', 'brise', 'alloy']);
});

test('the region of the language comes first, and a three-letter code still matches', () => {
  const regional = [
    { value: 'us', label: 'Us', language: 'en-US' },
    { value: 'gb', label: 'Gb', language: 'en-GB' },
  ];
  expect(ids(voiceGroups(regional, 'en-GB').recommended)).toEqual(['gb', 'us']);
  expect(ids(voiceGroups(voices, 'zh-CN').recommended)).toEqual(['bailin']);
  expect(baseLanguage(' EN_gb ')).toBe('en');
  expect(baseLanguage('')).toBeUndefined();
});

test('a search finds a voice by name, ID, language, accent or description', () => {
  const described = [
    ...voices,
    { value: 'de-de-x-1', label: 'Vera', language: 'de-DE', description: 'Calm and clear' },
  ];
  const found = (search: string) => {
    const { recommended, others } = voiceGroups(described, 'de', search);
    return ids([...recommended, ...others]);
  };
  expect(found('british')).toEqual(['halo']);
  expect(found('german calm')).toEqual(['de-de-x-1']);
  expect(found('x-1')).toEqual(['de-de-x-1']);
  expect(found('nobody')).toEqual([]);
});

test('a list starts with the language of the call', () => {
  const codes = ['de-DE', 'en-GB', 'en-US'];
  expect(listLanguage(codes, 'en-US')).toBe('en-US');
  expect(listLanguage(codes, 'de')).toBe('de-DE');
  expect(listLanguage(['de', 'en'], 'de-AT')).toBe('de');
  expect(listLanguage(codes, 'sv')).toBe('sv');
});

test('the closed field names the voice with its accent and language', () => {
  expect(voiceSummary(voices, 'halo')).toBe('Halo · British · English');
  expect(voiceSummary(voices, 'alloy')).toBe('Alloy');
  expect(voiceSummary(voices, undefined)).toBeUndefined();
  expect(voiceSummary(voices, 'voice_abc123')).toBe('voice_abc123');
});

test('speech eagerness is offered as the pause before a reply, with the provider default first', () => {
  const choices = eagernessChoices();
  expect(choices.map((choice) => choice.value)).toEqual(['default', 'low', 'medium', 'high']);
  expect(choices.map((choice) => choice.label).join(' ')).not.toMatch(/eager/i);
});

test('a value set by the profile is named on the first entry instead of the provider default', () => {
  expect(eagernessChoices('high')[0]!.label).toBe('Profile default (Shorter pause)');
});

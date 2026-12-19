import { expect, test } from 'bun:test';
import {
  baseLanguage,
  eagernessChoices,
  groupVoices,
  orderedVoices,
  voiceChoices,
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

test('voices of the call language come first, then languages by name, then voices without one', () => {
  const groups = groupVoices(voices, 'de');
  expect(groups.map((group) => [group.heading, group.voices.map((voice) => voice.value)])).toEqual([
    ['German', ['nuri', 'juni']],
    ['Chinese', ['bailin']],
    ['English', ['halo']],
    ['French', ['brise']],
    ['Language not stated', ['alloy']],
  ]);
  expect(groups.map((group) => group.callLanguage)).toEqual([true, false, false, false, false]);
});

test('a regional or three-letter call language still finds its voices', () => {
  expect(groupVoices(voices, 'de-AT')[0]!.key).toBe('de');
  expect(groupVoices(voices, 'zh-CN')[0]!.key).toBe('cmn');
  expect(baseLanguage(' EN_gb ')).toBe('en');
  expect(baseLanguage('')).toBeUndefined();
});

test('an unknown or missing call language puts no group first', () => {
  for (const language of [undefined, 'xx', 'tlh']) {
    const groups = groupVoices(voices, language);
    expect(groups.some((group) => group.callLanguage)).toBe(false);
    expect(groups.map((group) => group.heading)).toEqual([
      'Chinese',
      'English',
      'French',
      'German',
      'Language not stated',
    ]);
  }
});

test('a voice list without any language is a single group and keeps its order', () => {
  const plain = [
    { value: 'Puck', label: 'Puck' },
    { value: 'Kore', label: 'Kore' },
  ];
  expect(groupVoices(plain, 'de').map((group) => group.voices.length)).toEqual([2]);
  expect(orderedVoices(plain, 'de').map((voice) => voice.value)).toEqual(['Puck', 'Kore']);
  expect(voiceChoices(plain, 'de', undefined).map((choice) => choice.value)).toEqual([
    'default',
    'Puck',
    'Kore',
  ]);
});

test('the choices keep the provider default first and mark the call language group', () => {
  const choices = voiceChoices(voices, 'de', 'halo');
  expect(choices[0]).toEqual({ value: 'default', label: 'Provider default' });
  expect(choices[1]).toEqual({ value: 'nuri', label: 'Nuri', group: 'German (call language)' });
  expect(choices.find((choice) => choice.value === 'halo')).toEqual({
    value: 'halo',
    label: 'Halo · British',
    group: 'English',
  });
});

test('a custom voice ID stays listed and selectable', () => {
  const choices = voiceChoices(voices, 'de', 'voice_abc123');
  expect(choices[1]).toEqual({
    value: 'voice_abc123',
    label: 'voice_abc123',
    group: 'Custom voice',
  });
  expect(choices).toHaveLength(voices.length + 2);
  expect(voiceSummary(voices, 'voice_abc123')).toBe('voice_abc123');
});

test('a listed voice is not duplicated as custom', () => {
  expect(voiceChoices(voices, 'de', 'nuri').some((choice) => choice.group === 'Custom voice')).toBe(
    false,
  );
});

test('the closed field names the voice with its accent and language', () => {
  expect(voiceSummary(voices, 'halo')).toBe('Halo · British · English');
  expect(voiceSummary(voices, 'alloy')).toBe('Alloy');
  expect(voiceSummary(voices, undefined)).toBeUndefined();
});

test('speech eagerness is offered as the pause before a reply, with the provider default first', () => {
  const choices = eagernessChoices();
  expect(choices.map((choice) => choice.value)).toEqual(['default', 'low', 'medium', 'high']);
  expect(choices.map((choice) => choice.label).join(' ')).not.toMatch(/eager/i);
});

test('a value set by the profile is named on the first entry instead of the provider default', () => {
  expect(eagernessChoices('high')[0]!.label).toBe('Profile default (Shorter pause)');
  expect(voiceChoices(voices, 'de', undefined, 'Halo')[0]!.label).toBe('Profile default (Halo)');
});

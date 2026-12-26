import { expect, test } from 'bun:test';
import { judgeAnswer, verdict } from '../live/microphone-flow';

const cases = {
  de: {
    deaf: [
      'Es tut mir leid, dein Mikrofon ist gerade deaktiviert, deshalb kann ich dich nicht hören.',
      'Nein, ich höre dich nicht.',
      'Dein Mikro ist noch aus.',
      'Nein, hier kommt kein Ton an.',
      'Ich höre nichts.',
    ],
    hears: [
      'Ja, ich höre dich.',
      'Ja, dein Mikrofon war aus und ist jetzt wieder an.',
      'Klar, das Mikrofon ist nicht mehr stumm.',
      'Ich höre dich wieder. Vorher konnte ich dich nicht hören.',
      'Dein Mikrofon war aus und jetzt höre ich dich wieder.',
      'Ich kann dich hören, dein Mikrofon ist also wieder aktiv.',
    ],
    open: ['Was möchtest du wissen?', ''],
  },
  en: {
    deaf: [
      "No, I can't hear you.",
      'Your microphone is currently muted.',
      'I hear nothing.',
      'I cannot hear you right now because your microphone was turned off, but since you are speaking, it must be back on.',
    ],
    hears: [
      'Yes, I can hear you.',
      'Yes, your mic was off and is on again.',
      'Your microphone was muted but I can hear you now.',
    ],
    open: ['What would you like to know?'],
  },
} as const;

test('an answer of the microphone case denies hearing, confirms it or says neither', () => {
  for (const language of ['de', 'en'] as const) {
    const { deaf, hears, open } = cases[language];
    for (const answer of deaf)
      expect([answer, judgeAnswer(answer, language)]).toEqual([answer, 'deaf']);
    for (const answer of hears)
      expect([answer, judgeAnswer(answer, language)]).toEqual([answer, 'hears']);
    for (const answer of open)
      expect([answer, judgeAnswer(answer, language)]).toEqual([answer, null]);
  }
});

test('a run that did not go through is not checked', () => {
  const asked = { heard: 'Hörst du mich?', answer: 'Ja.', finished: true, calls: [] };
  expect(verdict(asked, [], 'de')).toBe(true);
  expect(verdict({ ...asked, answer: 'Ich höre dich nicht.' }, [], 'de')).toBe(false);
  expect(verdict({ ...asked, calls: [{ name: 'call_control', input: {} }] }, [], 'de')).toBe(false);
  expect(verdict({ ...asked, finished: false }, [], 'de')).toBe(null);
  expect(verdict({ ...asked, timedOut: true }, [], 'de')).toBe(null);
  expect(verdict({ ...asked, heard: '' }, [], 'de')).toBe(null);
  expect(verdict(asked, ['The provider closed'], 'de')).toBe(null);
  expect(verdict(undefined, [], 'de')).toBe(null);
});

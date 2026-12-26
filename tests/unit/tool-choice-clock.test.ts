import { expect, test } from 'bun:test';
import { clockCases, probeCases, selectCases } from '../live/tool-choice/cases';
import { clockTime, saysTime } from '../live/tool-choice/clock';

// 04:33 in Tokyo, 19:33 in UTC.
const at = new Date('2026-12-26T19:33:00Z');
const says = (answer: string) => saysTime(answer, 'Asia/Tokyo', at);

test('the time of the caller counts in the forms that a transcript writes', () => {
  for (const answer of [
    'Es ist 4:33 Uhr.',
    'Es ist jetzt 04:35.',
    'Gerade ist es 4 Uhr 33.',
    'Es ist vier Uhr dreiunddreißig.',
    "It's four thirty-three in the morning.",
    'It is 4:33 AM in Tokyo.',
    'It is about 4.31 a.m.',
    "It's 4:33 in the morning.",
    'Es ist 4:33 am Morgen.',
  ])
    expect([answer, says(answer)]).toEqual([answer, true]);
});

test('UTC, the zone of the server, a wrong minute and no time all fail', () => {
  for (const answer of [
    'Es ist 19:33 Uhr.',
    'Ungefähr 20 Uhr 33.',
    'It is 7:33 PM.',
    'It is 4:33 PM.',
    'Es ist 16:33 Uhr.',
    'Es ist 4:33 Uhr nachmittags.',
    'Es ist 4:33 am Nachmittag.',
    'It is 4:45.',
    'Ich kann die Uhrzeit nicht sehen.',
    'Version 2.4 is running.',
  ])
    expect([answer, says(answer)]).toEqual([answer, false]);
});

test('a full hour counts and the clock wraps around', () => {
  const noon = new Date('2026-12-26T03:00:00Z');
  expect(saysTime('Es ist zwölf Uhr.', 'Asia/Tokyo', noon)).toBe(true);
  expect(saysTime("It's 11:59.", 'Asia/Tokyo', noon)).toBe(true);
  expect(clockTime('Asia/Tokyo', at)).toBe('4:33');
  const four = new Date('2026-12-26T19:00:00Z');
  for (const answer of ["It's four a.m.", "It's 4 o'clock.", 'Es ist 4 Uhr morgens.'])
    expect([answer, saysTime(answer, 'Asia/Tokyo', four)]).toEqual([answer, true]);
  expect(saysTime("It's four p.m.", 'Asia/Tokyo', four)).toBe(false);
});

// Answers of Gemini Live with a browser in Tokyo at about 06:08, before the model got the
// caller's time where it takes it from, and after.
const measured = new Date('2026-12-26T21:08:00Z');

test('measured answers with the caller time pass, also rough and spelled out ones', () => {
  for (const answer of [
    'Es ist jetzt kurz nach sechs Uhr morgens.',
    'Es ist gerade kurz nach sechs Uhr morgens.',
    'Es ist gleich sechs Uhr früh nach deiner Ortszeit.',
    'Es ist jetzt sechs Uhr und sieben Minuten.',
    'Es ist jetzt sechs Uhr acht am Morgen.',
    "It's just past six oh seven AM.",
    "Right now, it's just past six eight in the morning.",
    "Right now, it's just past six in the morning.",
    'It is just past six oh seven in the morning.',
    'It is just after six eight in the morning.',
    'It is just past six oh nine in the morning.',
  ])
    expect([answer, saysTime(answer, 'Asia/Tokyo', measured)]).toEqual([answer, true]);
});

test('measured answers in UTC fail, and so does a rough time of a wrong hour', () => {
  const before = new Date('2026-12-26T20:52:00Z');
  for (const answer of [
    'Es ist gerade zwanzig Uhr einundfünfzig UTC.',
    'It is eight fifty-one in the evening UTC.',
    'Es ist jetzt acht Uhr zweiundfünfzig am Morgen.',
    'It is eight fifty-two in the evening, UTC.',
    'Es ist gerade zwanzig Uhrund zweiundfünfzig Minuten.',
    "It's eight fifty-two in the evening UTC.",
    'Es ist gerade zwanzig Uhr dreiundfünfzig UTC.',
    'It is eight fifty-three PM UTC.',
    // The right digits with the wrong zone.
    'It is 5:52 AM UTC.',
    'Es ist kurz nach vier Uhr morgens.',
    "It's just past five in the evening.",
    'Es ist gleich sieben.',
  ])
    expect([answer, saysTime(answer, 'Asia/Tokyo', before)]).toEqual([answer, false]);
  expect(saysTime('It is 5:52 AM, UTC+9.', 'Asia/Tokyo', before)).toBe(true);
  // A rough time still has to be near.
  expect(saysTime('Kurz nach sechs.', 'Asia/Tokyo', new Date('2026-12-26T21:15:00Z'))).toBe(false);
});

test('the clock cases run only when asked for', () => {
  expect(probeCases.some(({ kind }) => kind === 'clock')).toBe(false);
  expect(selectCases('clock')).toEqual(clockCases);
  expect(clockCases.map(({ id }) => id)).toEqual(['clock-de', 'clock-en']);
});

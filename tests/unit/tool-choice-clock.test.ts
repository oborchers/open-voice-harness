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

test('the clock cases run only when asked for', () => {
  expect(probeCases.some(({ kind }) => kind === 'clock')).toBe(false);
  expect(selectCases('clock')).toEqual(clockCases);
  expect(clockCases.map(({ id }) => id)).toEqual(['clock-de', 'clock-en']);
});

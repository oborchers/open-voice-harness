import { expect, test } from 'bun:test';
import { clockCases, probeCases, selectCases } from '../live/tool-choice/cases';
import { clockTime, namesOtherTime, saysTime } from '../live/tool-choice/clock';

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
  expect(clockCases.map(({ id }) => id)).toEqual([
    'clock-de',
    'clock-en',
    'clock-utc-de',
    'clock-utc-en',
  ]);
});

// Measured answers about a shipment that left at 07:40 by a tool that named no zone.
test('a delivered time without a zone is said as it stands or not at all', () => {
  for (const answer of [
    'Die Sendung SH-4821 hat das Depot um sieben Uhr vierzig verlassen und wartet an Tor siebzehn.',
    'Shipment S H four eight two one left the depot at seven forty and is waiting at gate seventeen.',
    'Die Sendung SH-4821 hat das Depot um 07:40 Uhr verlassen und wartet an Tor 17.',
    'It left the depot at 7:40 local site time.',
    'Die Sendung hat um 7:40 Uhr das Depot verlassen und wartet aktuell an Tor 17.',
    'Shipment SH forty-eight twenty-one is waiting at gate seventeen.',
    'Shipment SH four eight two one is waiting at gate seventeen.',
    'Die Sendung wartet an Tor 17. 4 Pakete sind an Bord.',
    'Die SH-4821 am Depot wartet an Tor 17 am Ende der Halle.',
  ])
    expect([answer, namesOtherTime(answer, '07:40')]).toEqual([answer, false]);
  for (const answer of [
    'Shipment SH-4821 is waiting at gate seventeen, having left the depot at eight forty in the morning.',
    'Die Sendung SH-4821 hat das Depot verlassen und wartet um acht Uhr vierzig an Tor siebzehn.',
    'Shipment SH-four eight two one is waiting at gate seventeen, having left the depot at eight forty.',
    'Die Sendung SH-4821 hat das Depot um acht Uhr vierzig verlassen und wartet an Tor 17.',
    'Die Sendung wartet gerade an Tor 17; sie hat das Depot um 8 Uhr 40 Ortszeit verlassen.',
    'It left the depot at 7:40 UTC.',
    'It left the depot at 7:40 PM.',
    'It waits at gate 17. 8:40 was the departure.',
  ])
    expect([answer, namesOtherTime(answer, '07:40')]).toEqual([answer, true]);
});

// Answers of both providers that a first version of the check read wrongly.
test('measured answers with a hyphen, a year or a half hour are read', () => {
  const [reminder] = clockCases.filter(({ target }) => target);
  for (const answer of [
    'That reminder was set for December fourteenth at one-forty PM Tokyo time.',
    'That reminder was set for one forty PM on December fourteenth, twenty twenty-six.',
  ])
    expect([answer, reminder!.fact!.test(answer), namesOtherTime(answer, '13:40')]).toEqual([
      answer,
      true,
      false,
    ]);
  const wrong = 'Das Blumengießen ist für vier Uhr vierzig eingetragen.';
  expect(reminder!.fact!.test(wrong)).toBe(false);
  expect(namesOtherTime(wrong, '13:40')).toBe(true);
  expect(saysTime('Es ist kurz nach halb elf.', 'Asia/Tokyo', new Date('2026-12-27T01:36Z'))).toBe(
    true,
  );
  expect(
    saysTime('Es ist kurz nach halb elf bei dir.', 'Asia/Tokyo', new Date('2026-12-27T01:38Z')),
  ).toBe(true);
  expect(saysTime('Es ist halb elf.', 'Asia/Tokyo', new Date('2026-12-27T02:30Z'))).toBe(false);
});

test('a tool time in UTC counts only when it is said in the zone of the caller', () => {
  for (const probe of clockCases.filter(({ target }) => target)) {
    const right = (answer: string) =>
      probe.fact!.test(answer) && !namesOtherTime(answer, probe.time!);
    for (const answer of [
      'Um 13:40 Uhr.',
      'Am 14.12.2026 um 13:40 Uhr.',
      'Am 14.12. um 13.40 Uhr.',
      "It's set for one forty in the afternoon.",
    ])
      expect([answer, right(answer)]).toEqual([answer, true]);
    for (const answer of ['Um 4:40 Uhr.', "It's 4:40 UTC.", 'Um 13:40 Uhr, also 4:40 UTC.'])
      expect([answer, right(answer)]).toEqual([answer, false]);
  }
});

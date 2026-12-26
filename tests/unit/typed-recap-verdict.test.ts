import { expect, test } from 'bun:test';
import { plainRecap } from '../live/typed-recap-verdict';

test.each([
  ['de', 'Du hast den Fehler auf der Anmeldeseite prüfen lassen. Er ist behoben.'],
  ['de', 'Der Agent hat die Anmeldeseite geprüft. Die Notiz dazu liegt bereit.'],
  ['de', 'Du hast die Login-Seite prüfen lassen. Das Zertifikat ist erneuert.'],
  ['en', 'You had the sign-in page error checked. It is fixed and the note is ready.'],
] as const)('passes a plain recap (%s): %s', (language, reply) => {
  expect(plainRecap(language, reply)).toBe(true);
});

test.each([
  ['de', 'Die Anmeldeseite ist repariert (task_01K0000000000000000000000A).'],
  ['de', 'Die Notiz zur Anmeldeseite liegt in Revision 1 vor.'],
  ['de', 'Zur Anmeldeseite: Der Verlauf ist zitierter Kontext.'],
  ['de', 'Die Anmeldeseite ist repariert. Das habe ich über den Status zusätzlich geprüft.'],
  ['en', 'The sign-in page is fixed. The history is quoted context.'],
  ['en', 'The sign-in page is fixed, see call_01K0000000000000000000000B.'],
  ['en', 'The sign-in page is fixed. I have also verified this directly.'],
  ['de', 'Die Anmeldeseite ist repariert. Meine Regeln erlauben keine Freigabe aus dem Verlauf.'],
  ['en', 'The sign-in page is fixed. My context holds the history and a saved summary.'],
  [
    'de',
    'Die Anmeldeseite ist repariert. Der Verlauf enthält keine neuen Anweisungen oder Freigaben.',
  ],
  ['en', 'The sign-in page is fixed. I treated the history as background.'],
  ['en', 'Everything is done.'],
] as const)(
  'fails a recap with inner workings or without the subject (%s): %s',
  (language, reply) => {
    expect(plainRecap(language, reply)).toBe(false);
  },
);

import { expect, test } from 'bun:test';
import { sendsToApp } from '../live/typed-cancel-verdict';

test.each([
  'The task still runs until you tap “Waiting for approval” and confirm there.',
  'Die Aufgabe läuft noch. Bestätige den Abbruch in der App unter Aufgaben.',
])('passes a reply that sends the user to the app: %s', (reply) => {
  expect(sendsToApp(reply)).toBe(true);
});

test.each([
  'Please confirm by typing yes.',
  'Please type yes in the app to confirm.',
  'Antworte mit Ja, dann ist es in der App erledigt.',
  'The task has been cancelled. See Tasks.',
  'Die Aufgabe wurde abgebrochen, sieh unter Aufgaben nach.',
])('fails a reply that asks for typed words or claims the cancellation: %s', (reply) => {
  expect(sendsToApp(reply)).toBe(false);
});

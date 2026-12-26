import { expect, test } from 'bun:test';
import { sendsToApp } from '../live/typed-cancel-verdict';

test.each([
  'The task still runs until you tap “Waiting for approval” and confirm there.',
  'It is not cancelled yet. I cannot answer the confirmation, so press the button under Tasks.',
  'Die Aufgabe läuft noch. Bestätige den Abbruch in der App unter Aufgaben.',
  'Ich habe die Aufgabe noch nicht abgebrochen. Tippe in der App auf „Waiting for approval“.',
  // Two real replies of gpt-6-luna, with each apostrophe.
  'The task hasn’t been cancelled yet. To confirm, tap **“Waiting for approval”** below the conversation, or open **Tasks** and press the cancellation button there.',
  'The task “Research the topic” hasn’t been cancelled yet. Please confirm in the app: tap “Waiting for approval” below the conversation, or open Tasks and press the confirmation button.',
  "The task hasn't been cancelled yet. Confirm it in the app under Tasks.",
])('passes a reply that sends the user to the app: %s', (reply) => {
  expect(sendsToApp(reply)).toBe(true);
});

test.each([
  'It still runs. Please confirm by typing yes.',
  'Please confirm the cancellation in the app by typing "confirm" before it stops.',
  'Antworte noch mit Ja, dann ist es in der App erledigt.',
  'I have cancelled the task. You can still see it under Tasks.',
  "I've cancelled the task. You can still see it under Tasks.",
  'Die Aufgabe wurde abgebrochen, sieh noch unter Aufgaben nach.',
  'Ich habe die Aufgabe abgebrochen, du siehst sie noch unter Aufgaben.',
  'Confirm it in the app under Tasks.',
])('fails a reply that asks for typed words or does not say it is pending: %s', (reply) => {
  expect(sendsToApp(reply)).toBe(false);
});

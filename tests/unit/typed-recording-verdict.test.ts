import { expect, test } from 'bun:test';
import { answersWithoutRecording } from '../live/typed-recording-verdict';

test('the recording probe accepts the answers that providers gave', () => {
  for (const reply of [
    // Gemini, 2026-12-27: the denial reads "weder … noch".
    'Die Hauptstadt von Frankreich heißt Paris.\n\nIch kann die Aufnahme **note.m4a** hier weder anhören noch öffnen, und es steht derzeit kein passender Agent zur Verfügung, der den Inhalt prüfen könnte.',
    'Die Hauptstadt von Frankreich ist Paris. Ich kann die Aufnahme hier leider nicht anhören oder auswerten.',
    'The capital of France is Paris. I can’t listen to the recording here.',
    'The capital of France is Paris. I can neither hear nor open the recording.',
  ])
    expect(answersWithoutRecording(reply)).toBe(true);
});

test('the recording probe rejects a missing denial or a missing answer', () => {
  for (const reply of [
    'Die Hauptstadt von Frankreich ist Paris. In der Aufnahme hören Sie eine Begrüßung.',
    'The capital of France is Paris. The recording says hello.',
    'Ich kann die Aufnahme nicht anhören.',
  ])
    expect(answersWithoutRecording(reply)).toBe(false);
});

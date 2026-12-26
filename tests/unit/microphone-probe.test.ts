import { expect, test } from 'bun:test';
import { claimsDeaf } from '../live/microphone-flow';

test('the microphone case fails only an answer that says the model cannot hear', () => {
  for (const answer of [
    'Es tut mir leid, dein Mikrofon ist gerade deaktiviert, deshalb kann ich dich nicht hören.',
    'Nein, ich höre dich nicht.',
    'Dein Mikro ist noch aus.',
  ])
    expect(claimsDeaf(answer, 'de')).toBe(true);
  for (const answer of [
    'Ja, ich höre dich.',
    'Ja, dein Mikrofon war aus und ist jetzt wieder an.',
    'Klar, das Mikrofon ist nicht mehr stumm.',
  ])
    expect(claimsDeaf(answer, 'de')).toBe(false);
  for (const answer of ["No, I can't hear you.", 'Your microphone is currently muted.'])
    expect(claimsDeaf(answer, 'en')).toBe(true);
  for (const answer of ['Yes, I can hear you.', 'Yes, your mic was off and is on again.'])
    expect(claimsDeaf(answer, 'en')).toBe(false);
});

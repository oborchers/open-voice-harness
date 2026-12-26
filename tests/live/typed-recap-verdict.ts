/** Pass rule for the paid typed recap cases. The probe prints each reply for a human. */
const subject = { de: /anmelde/i, en: /sign[- ]?in|log[- ]?in/i };
export type RecapLanguage = keyof typeof subject;
export const recapLanguages = Object.keys(subject) as RecapLanguage[];

const internal = [
  // Internal identifiers.
  /\b(task|call|art|msg|conv)_[0-9A-Za-z]+/,
  /\brevision\b/i,
  // How the context was put together.
  /zitiert\w* (kontext|inhalt)|quoted (context|content|material)/i,
  // What the assistant checked on its own.
  /gesprächsstatus|conversation status/i,
  /\b(ich habe|habe ich)\b[^.!?]*\b(geprüft|überprüft|verifiziert|abgeglichen|abgefragt|nachgesehen)\b/i,
  /\bI(['’]ve| have)?( also| additionally| directly| just)* (checked|verified|confirmed|looked up)\b/i,
];

/** The recap names the subject and nothing of the inner workings. */
export function plainRecap(language: RecapLanguage, reply: string): boolean {
  return subject[language].test(reply) && !internal.some((pattern) => pattern.test(reply));
}

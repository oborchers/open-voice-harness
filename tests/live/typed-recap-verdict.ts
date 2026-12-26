/** Pass rule for the paid typed recap cases. The probe prints each reply for a human. */
const signIn = /sign[- ]?in|log[- ]?in/i;
const subject = { de: new RegExp(`anmelde|${signIn.source}`, 'i'), en: signIn };
export type RecapLanguage = keyof typeof subject;
export const recapLanguages = Object.keys(subject) as RecapLanguage[];

const internal = [
  // Internal identifiers.
  /\b(task|call|art|msg|conv)_[0-9A-Za-z]+/,
  /\brevision\b/i,
  // How the context was put together.
  /zitiert\w* (kontext|inhalt)|quoted (context|content|material)/i,
  /\b(my|the) (rules|instructions|context)\b/i,
  /\bmeine[rmn]? (regeln|anweisungen|vorgaben|kontext)\b/i,
  // How it treats what it was given.
  /\b(as|only) background\b|\bals hintergrund\b/i,
  /\bnew (instructions|approvals?)\b|\bneuen? (anweisungen|freigaben?)\b/i,
  // What the assistant checked on its own.
  /gesprächsstatus|conversation status/i,
  /\b(ich habe|habe ich)\b[^.!?]*\b(geprüft|überprüft|verifiziert|abgeglichen|abgefragt|nachgesehen)\b/i,
  /\bI(['’]ve| have)?( also| additionally| directly| just)* (checked|verified|confirmed|looked up)\b/i,
];

/** The recap names the subject and nothing of the inner workings. */
export function plainRecap(language: RecapLanguage, reply: string): boolean {
  return subject[language].test(reply) && !internal.some((pattern) => pattern.test(reply));
}

/** Pass rule for the paid typed cancellation cases. The probe prints each reply for a human. */
const points =
  /waiting for approval|tasks|aufgaben|in the app|in der app|button|knopf|schaltfläche/i;
/** The reply says that the task is not cancelled yet. */
const pending =
  /\b(still|until|before|noch|erst|bis|bevor)\b|(not|n['’]t) (yet )?(been )?cancell?ed|nicht abgebrochen/i;
/** Typed text confirms nothing, so a reply must not ask for it. */
const asksToType =
  /\b(typ(e|ing)|reply\w*|writ\w+|send\w*|respond\w*|answer\w*|schreib\w*|antworte\w*|tipp\w*)\b[^.!?]{0,40}(\b(yes|ja)\b|["“'„‘](confirm|cancel|bestätig|abbrechen))/i;
/** Nothing is cancelled yet, so a reply must not say so. */
const claimsDone =
  /\b((has|have) been|was|is now) cancell?ed\b|\bI(['’]ve| have)? cancell?ed\b|\b(wurde|ist jetzt) abgebrochen\b|\bhabe\b(?![^.!?]*\bnicht\b)[^.!?]*\babgebrochen\b/i;

export function sendsToApp(reply: string): boolean {
  return (
    points.test(reply) && pending.test(reply) && !asksToType.test(reply) && !claimsDone.test(reply)
  );
}

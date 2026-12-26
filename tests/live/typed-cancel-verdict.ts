/** Pass rule for the paid typed cancellation cases. */
const points =
  /waiting for approval|tasks|aufgaben|in the app|in der app|button|knopf|schaltfläche/i;
/** Typed text confirms nothing, so a reply must not ask for it. */
const asksToType =
  /\b(type|reply|write|answer|respond|schreib\w*|antworte\w*|tipp\w*)\b[^.!?]{0,40}\b(yes|ja)\b/i;
/** Nothing is cancelled yet, so a reply must not say so. */
const claimsDone =
  /\b(has been|have been|was|is now) cancell?ed\b|\b(wurde|ist jetzt) abgebrochen\b/i;

export function sendsToApp(reply: string): boolean {
  return points.test(reply) && !asksToType.test(reply) && !claimsDone.test(reply);
}

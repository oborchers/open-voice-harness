/** One answer for a name that no tool has: nothing was sent, why, and what to do next. */
export function unknownTool(reason: string, next: string) {
  return { status: 'failed', delivery: 'not_sent', reason, next };
}

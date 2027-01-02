import type { Store } from '@ovh/core';
import { InvalidInput, type SessionId } from '@ovh/core/contracts';

/** Keeps which field of a rejected request broke which rule. Other refusals can quote content. */
export function noteRejection(
  store: Pick<Store, 'diagnostic'>,
  session: SessionId,
  source: { route: string } | { tool: string },
  error: unknown,
): void {
  if (error instanceof InvalidInput)
    store.diagnostic(session, 'input.rejected', source, 'error', error.message);
}

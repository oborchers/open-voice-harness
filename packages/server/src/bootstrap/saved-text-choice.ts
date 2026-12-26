import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';

/**
 * The saved model and effort of a conversation that apply to the connection. A choice made
 * for the other provider rests and applies again when that provider is selected.
 */
export function savedTextChoice(
  store: Store,
  session: SessionId,
  fits: ((choice: { model?: string; effort?: string }) => boolean) | undefined,
) {
  const model = store.textModels.get(session) ?? undefined;
  const effort = store.textEfforts.get(session) ?? undefined;
  // An effort saved with a resting model rests with it.
  if (model && fits && !fits({ model })) return {};
  return {
    ...(model ? { model } : {}),
    ...(effort && (!fits || fits({ effort })) ? { effort } : {}),
  };
}

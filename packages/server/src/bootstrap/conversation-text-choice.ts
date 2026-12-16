import type { Store } from '@ovh/core';
import type { ConversationTextModelSettings, SessionId } from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import type { typedModelRoute } from './typed-model';

type Route = ReturnType<typeof typedModelRoute>;

export function conversationTextChoice(
  store: Store,
  session: SessionId,
  route: (reference?: undefined, model?: string | null) => Route,
  fixed: boolean,
) {
  const settings = (): ConversationTextModelSettings => {
    const base = route(undefined, null);
    const override = store.conversations.textModels.get(session);
    if (!base)
      return {
        selectable: false,
        ...(override ? { model: override, override } : {}),
        problem: 'No text connection is available.',
      };
    try {
      const current = route();
      return {
        model: current!.model,
        defaultModel: base.model,
        ...(override ? { override } : {}),
        selectable: !fixed && base.selectable,
      };
    } catch (error) {
      return {
        ...(override ? { model: override, override } : {}),
        defaultModel: base.model,
        selectable: !fixed && base.selectable,
        problem: error instanceof InputError ? error.message : 'The text choice is unavailable.',
      };
    }
  };
  return {
    settings,
    save(model: string | null) {
      if (fixed && model !== null) throw new InputError('This text connection uses a fixed model.');
      if (model !== null && !route(undefined, model))
        throw new InputError('No text connection is available.');
      store.conversations.textModels.set(session, model);
      return settings();
    },
  };
}

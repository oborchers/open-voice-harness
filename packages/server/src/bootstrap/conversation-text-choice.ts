import type { Store } from '@ovh/core';
import type { ConversationTextModelSettings, SessionId } from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import type { typedModelRoute } from './typed-model';

type Route = ReturnType<typeof typedModelRoute>;
export type TextChoiceChange = { model?: string | null; reasoningEffort?: string | null };

export function conversationTextChoice(
  store: Store,
  session: SessionId,
  route: (reference?: undefined, model?: string | null, effort?: string | null) => Route,
  fixed: boolean,
) {
  const settings = (): ConversationTextModelSettings => {
    const base = route(undefined, null, null);
    const override = store.textModels.get(session);
    const reasoningEffort = store.textEfforts.get(session);
    const saved = {
      ...(override ? { override } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
    if (!base)
      return {
        selectable: false,
        ...(override ? { model: override } : {}),
        ...saved,
        problem: 'No text connection is available.',
      };
    try {
      const current = route();
      const withoutEffort = route(undefined, undefined, null);
      return {
        model: current!.model,
        defaultModel: base.model,
        ...saved,
        selectable: !fixed && base.selectable,
        ...(fixed || !current!.efforts.length ? {} : { efforts: current!.efforts }),
        ...(current!.effort ? { effort: current!.effort } : {}),
        ...(withoutEffort?.effort ? { defaultEffort: withoutEffort.effort } : {}),
      };
    } catch (error) {
      return {
        ...(override ? { model: override } : {}),
        defaultModel: base.model,
        ...saved,
        selectable: !fixed && base.selectable,
        problem: error instanceof InputError ? error.message : 'The text choice is unavailable.',
      };
    }
  };
  return {
    settings,
    save(change: TextChoiceChange) {
      const { model, reasoningEffort } = change;
      if (fixed && ((model ?? null) !== null || (reasoningEffort ?? null) !== null))
        throw new InputError('This text connection uses a fixed model.');
      const nextModel = model === undefined ? (store.textModels.get(session) ?? null) : model;
      let nextEffort =
        reasoningEffort === undefined ? (store.textEfforts.get(session) ?? null) : reasoningEffort;
      const missing = () => new InputError('No text connection is available.');
      if (nextModel !== null && !route(undefined, nextModel, null)) throw missing();
      if (nextEffort !== null) {
        try {
          if (!route(undefined, nextModel, nextEffort)) throw missing();
        } catch (error) {
          // A model change clears an effort the new model cannot use; an explicit effort is refused.
          if (reasoningEffort !== undefined || !(error instanceof InputError)) throw error;
          nextEffort = null;
        }
      }
      if (model !== undefined) store.textModels.set(session, model);
      store.textEfforts.set(session, nextEffort);
      return settings();
    },
  };
}

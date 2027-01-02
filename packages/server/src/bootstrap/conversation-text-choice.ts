import type { Store } from '@ovh/core';
import type { ConversationTextModelSettings, SessionId } from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import { savedTextChoice } from './saved-text-choice';
import type { typedModelRoute } from './typed-model';

type Route = ReturnType<typeof typedModelRoute>;
export type TextChoiceChange = { model?: string | null; reasoningEffort?: string | null };

export function conversationTextChoice(
  store: Store,
  session: SessionId,
  route: RouteFn & { fits?: () => Parameters<typeof savedTextChoice>[2] },
  fixed: boolean,
) {
  const settings = (): ConversationTextModelSettings => {
    const base = route(undefined, null, null);
    const { model: override, effort: reasoningEffort } = savedTextChoice(
      store,
      session,
      route.fits?.(),
    );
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
      return {
        model: current!.model,
        defaultModel: base.model,
        nativeMediaTypes: current!.nativeMediaTypes,
        ...saved,
        selectable: !fixed && base.selectable,
        ...(fixed || !current!.efforts.length ? {} : { efforts: current!.efforts }),
        ...(current!.effort ? { effort: current!.effort } : {}),
        ...defaultEffort(route),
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
      const current = savedTextChoice(store, session, route.fits?.());
      const nextModel = model === undefined ? (current.model ?? null) : model;
      const saved = reasoningEffort === undefined ? current.effort : reasoningEffort;
      const nextEffort = checkedEffort(route, nextModel, saved ?? null, {
        explicit: reasoningEffort !== undefined,
        modelChanged: model !== undefined,
      });
      store.transaction(() => {
        const chosen = () =>
          JSON.stringify([store.textModels.get(session), store.textEfforts.get(session)]);
        const before = chosen();
        store.textModels.set(session, nextModel);
        store.textEfforts.set(session, nextEffort);
        if (chosen() !== before)
          store.recordEvent(session, 'config.changed', { fields: ['conversation.textModel'] });
      });
      return settings();
    },
  };
}

type RouteFn = (reference?: undefined, model?: string | null, effort?: string | null) => Route;

/** The profile effort must not hide a valid conversation choice, so it is read on its own. */
function defaultEffort(route: RouteFn) {
  try {
    const effort = route(undefined, undefined, null)?.effort;
    return effort ? { defaultEffort: effort } : {};
  } catch {
    return {};
  }
}

/** A model change clears an effort the new model cannot use; an explicit effort is refused. */
function checkedEffort(
  route: RouteFn,
  model: string | null,
  effort: string | null,
  { explicit, modelChanged }: { explicit: boolean; modelChanged: boolean },
) {
  const missing = () => new InputError('No text connection is available.');
  // The intended effort replaces the profile effort, so it is checked first and alone.
  if (effort !== null) {
    try {
      if (!route(undefined, model, effort)) throw missing();
      return effort;
    } catch (error) {
      if (explicit || !(error instanceof InputError)) throw error;
    }
  }
  // Clearing the effort alone must work even when the connection is gone.
  if (modelChanged && model !== null && !route(undefined, model, null)) throw missing();
  return null;
}

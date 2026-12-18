import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationTextModelSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';

/** A pending Home choice stays local until a conversation is prepared. */
export function useConversationTextChoice(api: Api, viewed: string | undefined) {
  const [pending, setPending] = useState<string | null>(null);
  const [pendingEffort, setPendingEffort] = useState<string | null>(null);
  const [stored, setStored] = useState<{ id: string; value: ConversationTextModelSettings }>();
  const [failure, setFailure] = useState<{ id: string | undefined; text: string }>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const revision = useRef(0);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  const target = useRef(viewed);
  target.current = viewed;
  useEffect(() => {
    if (!viewed) return;
    let current = true;
    const request = ++revision.current;
    setPending(null);
    setPendingEffort(null);
    setFailure(undefined);
    void api.conversationTextModel(viewed).then(
      (value) => current && request === revision.current && setStored({ id: viewed, value }),
      () =>
        current &&
        request === revision.current &&
        setFailure({ id: viewed, text: 'Text choice could not be loaded. Try again.' }),
    );
    return () => {
      current = false;
    };
  }, [api, viewed, attempt]);
  const value = stored?.id === viewed ? stored?.value : undefined;
  const problem = failure?.id === viewed ? failure?.text : undefined;
  async function save(write: (id: string) => Promise<ConversationTextModelSettings>) {
    const id = viewed;
    if (!id) return;
    revision.current++;
    setBusy(true);
    setFailure(undefined);
    try {
      const next = await write(id);
      if (target.current === id) setStored({ id, value: next });
    } catch (error) {
      if (target.current === id)
        setFailure({
          id,
          text:
            error instanceof ApiError && error.reason
              ? error.reason
              : 'Text choice could not be saved. Try again.',
        });
    } finally {
      setBusy(false);
    }
  }
  return {
    value,
    pending: viewed ? null : pending,
    pendingEffort: viewed ? null : pendingEffort,
    loading: !!viewed && !value && !problem,
    busy,
    problem,
    reload,
    /** `supported` lists the efforts of the new model, so a pending effort it lacks is dropped. */
    async choose(model: string | null, supported?: string[]) {
      if (viewed) return save((id) => api.saveConversationTextModel(id, model));
      setPending(model);
      if (supported && pendingEffort && !supported.includes(pendingEffort)) setPendingEffort(null);
    },
    /** On the start page the effort stays local until the conversation exists. */
    async chooseEffort(effort: string | null) {
      if (viewed) return save((id) => api.saveConversationTextEffort(id, effort));
      setPendingEffort(effort);
    },
    prepare: async (id: string) => {
      if (pending !== null) await api.saveConversationTextModel(id, pending);
      if (pendingEffort !== null) await api.saveConversationTextEffort(id, pendingEffort);
    },
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationTextModelSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';

/** A pending Home choice stays local until a conversation is prepared. */
export function useConversationTextChoice(api: Api, viewed: string | undefined) {
  const [pending, setPending] = useState<string | null>(null);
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
  return {
    value,
    pending: viewed ? null : pending,
    loading: !!viewed && !value && !problem,
    busy,
    problem,
    reload,
    async choose(model: string | null) {
      if (!viewed) {
        setPending(model);
        return;
      }
      revision.current++;
      setBusy(true);
      setFailure(undefined);
      try {
        const next = await api.saveConversationTextModel(viewed, model);
        if (target.current === viewed) setStored({ id: viewed, value: next });
      } catch (error) {
        if (target.current === viewed)
          setFailure({
            id: viewed,
            text:
              error instanceof ApiError && error.reason
                ? error.reason
                : 'Text choice could not be saved. Try again.',
          });
      } finally {
        setBusy(false);
      }
    },
    prepare: (id: string) =>
      pending === null ? Promise.resolve() : api.saveConversationTextModel(id, pending),
  };
}
export type ConversationTextChoice = ReturnType<typeof useConversationTextChoice>;

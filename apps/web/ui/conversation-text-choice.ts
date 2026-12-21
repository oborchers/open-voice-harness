import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConversationTextModelSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import { settingsQueries } from './settings-queries';

/** A pending Home choice stays local until a conversation is prepared. */
export function useConversationTextChoice(api: Api, viewed: string | undefined) {
  const client = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [pendingEffort, setPendingEffort] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string | undefined; text: string }>();
  const [busy, setBusy] = useState(false);
  const stored = useQuery({ ...settingsQueries.textModel(api, viewed), enabled: !!viewed });
  useEffect(() => {
    if (!viewed) return;
    setPending(null);
    setPendingEffort(null);
    setFailure(undefined);
  }, [viewed]);
  const value = viewed ? stored.data : undefined;
  const unread = stored.isError && !value;
  const problem =
    failure && failure.id === viewed
      ? failure.text
      : unread
        ? 'Text choice could not be loaded. Try again.'
        : undefined;
  async function save(write: (id: string) => Promise<ConversationTextModelSettings>) {
    const id = viewed;
    if (!id) return;
    const { queryKey } = settingsQueries.textModel(api, id);
    setBusy(true);
    setFailure(undefined);
    try {
      const next = await write(id);
      // A read that began before this write must not replace what the server confirmed.
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, next);
    } catch (error) {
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
    reload: () => {
      setFailure(undefined);
      void stored.refetch();
    },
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

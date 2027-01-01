import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConversationTextModelSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import { saveSetting, settingsQueries } from './settings-queries';

/** A pending Home choice stays local until a conversation is prepared. */
export function useConversationTextChoice(
  api: Api,
  viewed: string | undefined,
  selected: string | undefined,
) {
  const client = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [pendingEffort, setPendingEffort] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string | undefined; text: string }>();
  const [busy, setBusy] = useState(false);
  const stored = useQuery({ ...settingsQueries.textModel(api, viewed), enabled: !!viewed });
  // Every conversation of the folder shares the voice adapter, so the start page asks the
  // selected one which files the text model reads.
  const shared = viewed ?? selected;
  const files = useQuery({ ...settingsQueries.textModel(api, shared), enabled: !!shared });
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
    setBusy(true);
    setFailure(undefined);
    try {
      await saveSetting(client, settingsQueries.textModel(api, id), () => write(id));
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
    nativeMediaTypes: files.data?.nativeMediaTypes,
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

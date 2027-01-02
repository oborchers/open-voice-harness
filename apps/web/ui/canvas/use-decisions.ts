import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Decision, DecisionAnswer } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import { useBenchStore } from './use-bench';

const decisionsKey = ['decisions'] as const;

export function useDecisions({ api }: Ports, enabled: boolean) {
  return useQuery({
    queryKey: decisionsKey,
    queryFn: () => api.decisions(),
    enabled,
    refetchOnMount: 'always',
  });
}

/** The selected decision, also after it left the list because it was carried out or closed. */
export function useSelectedDecision(
  { api }: Ports,
  listed: Decision[] | undefined,
  id: string | undefined,
): Decision | undefined {
  const found = listed?.find((decision) => decision.id === id);
  const single = useQuery({
    queryKey: [...decisionsKey, id],
    queryFn: () => api.decision(id!),
    enabled: !!id && !!listed && !found,
    refetchOnMount: 'always',
  });
  return found ?? (id ? single.data : undefined);
}

/** What the user chose and wrote but has not sent. It stays while they look at something else. */
export interface Draft {
  note: string;
  /** What the user asks back. */
  question: string;
  picked: string[];
  values: Record<string, string>;
}
const emptyDraft: Draft = { note: '', question: '', picked: [], values: {} };

export type Answering = Omit<DecisionAnswer, 'request_id' | 'revision'>;

interface Outgoing {
  answer: DecisionAnswer;
  /** The server did not confirm it. Trying again sends the same answer under the same key. */
  lost: boolean;
}

function without<T>(all: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
}

/**
 * Answers on their way. It lives beside the workspace, so leaving the canvas loses neither a
 * draft nor an answer that still waits for the server.
 */
export function useAnswers({ api, env }: Ports) {
  const client = useQueryClient();
  const [outgoing, setOutgoing] = useState<Record<string, Outgoing>>({});
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const bench = useBenchStore();
  const keep = (decision: Decision) =>
    client.setQueryData<Decision[]>(decisionsKey, (all) =>
      all?.map((other) => (other.id === decision.id ? decision : other)),
    );

  /** True when the server took the answer. */
  async function deliver(id: string, answer: DecisionAnswer): Promise<boolean> {
    setOutgoing((all) => ({ ...all, [id]: { answer, lost: false } }));
    setRefused((all) => without(all, id));
    try {
      const outcome = await api.answerDecision(id, answer);
      if (outcome.decision) keep(outcome.decision);
      setOutgoing((all) => without(all, id));
      if (outcome.accepted) {
        setDrafts((all) => without(all, id));
        // Taking an answer back leaves the question as the user laid it out.
        if (answer.kind !== 'revoke') bench.forget(id);
      } else setRefused((all) => ({ ...all, [id]: outcome.reason }));
      void client.invalidateQueries({ queryKey: decisionsKey });
      return outcome.accepted;
    } catch {
      setOutgoing((all) => ({ ...all, [id]: { answer, lost: true } }));
      return false;
    }
  }

  return {
    bench,
    draft: (id: string) => drafts[id] ?? emptyDraft,
    write: (id: string, draft: Draft) => setDrafts((all) => ({ ...all, [id]: draft })),
    state: (id: string) => ({ outgoing: outgoing[id], refused: refused[id] }),
    send: (id: string, revision: number, answer: Answering) =>
      deliver(id, { ...answer, revision, request_id: env.uuid() }),
    retry: (id: string) => {
      const waiting = outgoing[id];
      return waiting ? deliver(id, waiting.answer) : Promise.resolve(false);
    },
  };
}
export type Answers = ReturnType<typeof useAnswers>;

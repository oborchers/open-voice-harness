import { useEffect, useState } from 'react';
import type { Decision } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import { following, lists, undoable, walk } from './model';
import { inScope, overview, placing, type Scope } from './scope';
import { useDecisions, useSelectedDecision, type Answers } from './use-decisions';

/** Deadlines and "Later" move on their own, so the view reads the time again now and then. */
function useNow({ env }: Ports): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => env.every(30_000, () => setNow(Date.now())), [env]);
  return now;
}

/**
 * The cards in their order: which part of them is walked through, which one is shown and whether
 * the full list is open instead. A shown card stays until the user moves on.
 */
export function useStack(ports: Ports, answers: Answers, signedIn: boolean) {
  const query = useDecisions(ports, signedIn);
  const now = useNow(ports);
  const all = query.data ?? [];
  const value = query.data && lists(query.data, now);
  const [scope, setScope] = useState<Scope>();
  const [chosen, setChosen] = useState<{ id: string; asked: boolean }>();
  const [listed, setListed] = useState(false);
  const [given, setGiven] = useState<string[]>([]);
  const place = placing(all);
  const within = (id: string, part: Scope | undefined) => {
    const found = all.find((decision) => decision.id === id);
    return !part || (!!found && inScope(place(found), part));
  };
  const total = value ? walk(value) : [];
  const order = total.filter((id) => within(id, scope));
  if (!chosen && !listed && order[0]) setChosen({ id: order[0], asked: false });
  const decision = useSelectedDecision(ports, query.data, chosen?.id);
  const choose = (id: string | undefined) => setChosen(id ? { id, asked: true } : undefined);

  /** Opens a question from the list, also one outside the part that is walked through. */
  const open = (id: string) => {
    if (!within(id, scope)) setScope(undefined);
    setListed(false);
    choose(id);
  };
  /** Walks through one part, or through everything, and never moves to another by itself. */
  const narrowTo = (part: Scope | undefined) => {
    setScope(part);
    setListed(false);
    // A card that belongs to the part stays; else the first of the part comes.
    setChosen((current) => (current && within(current.id, part) ? current : undefined));
  };
  /** After an answer the next question comes, unless the user has already moved on. */
  const answered = (id: string, walked: string[]) => {
    const next = following(walked, id);
    setGiven((ids) => [...ids.filter((other) => other !== id), id]);
    setChosen((current) => {
      if (current?.id !== id) return current;
      return next ? { id: next, asked: true } : undefined;
    });
  };
  const last = all.find(({ id }) => id === given.at(-1));
  const undo = (target: Decision) => {
    open(target.id);
    void answers.send(target.id, target.revision, { kind: 'revoke' }).then((accepted) => {
      if (accepted) setGiven((ids) => ids.filter((id) => id !== target.id));
    });
  };
  const parts = decision
    ? [place(decision)].flatMap(({ area, topic }) =>
        [area === undefined ? [] : [{ area }], [{ area, topic }]].flat(),
      )
    : [];
  return {
    query,
    now,
    all,
    value,
    order,
    total: total.length,
    decision,
    asked: !!chosen?.asked,
    parts,
    scope,
    overview: overview(all, now),
    listed,
    given: given.length,
    choose,
    open,
    narrowTo,
    answered,
    list: setListed,
    undo: last && undoable(last) ? () => undo(last) : undefined,
  };
}
export type Stack = ReturnType<typeof useStack>;

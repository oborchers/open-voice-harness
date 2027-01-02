import { useCallback, useEffect, useState } from 'react';
import type { Decision } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import { useDocuments } from './documents';
import { following, lists, undoable, walk } from './model';
import {
  gathered,
  inScope,
  overview,
  partNamed,
  placing,
  things,
  type Placed,
  type Scope,
} from './scope';
import { useDecisions, useSelectedDecision, type Answers } from './use-decisions';

/** Deadlines and "Later" move on their own, so the view reads the time again now and then. */
function useNow({ env }: Ports): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => env.every(30_000, () => setNow(Date.now())), [env]);
  return now;
}

/** The decisions and sheets of the folder: in the order of the stack, and where each belongs. */
function useWaiting(ports: Ports, signedIn: boolean) {
  const query = useDecisions(ports, signedIn);
  const documents = useDocuments(ports, signedIn);
  const now = useNow(ports);
  const all = query.data ?? [];
  const sheets = [...(documents.data ?? [])].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
  const value = query.data && lists(query.data, now);
  const everything = things(all, sheets, now);
  const place = placing(everything);
  const within = (id: string, part: Scope | undefined) => {
    const found = everything.find((thing) => thing.id === id);
    return !part || (!!found && inScope(place(found), part));
  };
  // Decisions come first, then the sheets to read.
  const total = value ? [...walk(value), ...sheets.map(({ id }) => id)] : [];
  const placeOf = (id: string) => {
    const found = everything.find((thing) => thing.id === id);
    return found && place(found);
  };
  return {
    query,
    documents,
    now,
    all,
    sheets,
    value,
    total,
    within,
    placeOf,
    overview: overview(everything),
  };
}

/** The chosen ID, if it is one of this kind. */
const ofKind = (chosen: { id: string } | undefined, prefix: string) =>
  chosen?.id.startsWith(prefix) ? chosen.id : undefined;

/** Which part is walked through and which card is shown. */
interface View {
  scope?: Scope | undefined;
  chosen?: { id: string; asked: boolean } | undefined;
}

/** The parts that a card belongs to: its area, if it has one, and its topic. */
function partsOf(place: Placed | undefined, together: boolean): Scope[] {
  if (!place) return [];
  if (place.area !== undefined) return [{ area: place.area }, place];
  // "Other" means all that no area holds once the overview has it so.
  return [together && !place.topic ? {} : place];
}

/**
 * The cards in their order: which part of them is walked through, which one is shown and whether
 * the full list is open instead. A shown card stays until the user moves on.
 */
export function useStack(ports: Ports, answers: Answers, signedIn: boolean) {
  const waiting = useWaiting(ports, signedIn);
  const { query, documents, all, sheets, total, within, placeOf, now } = waiting;
  // The part and the card change together, so a late confirmation sees both as they are then.
  const [{ scope, chosen }, setView] = useState<View>({});
  const setChosen = (card: View['chosen']) => setView((view) => ({ ...view, chosen: card }));
  const [listed, setListed] = useState(false);
  const [given, setGiven] = useState<string[]>([]);
  const order = total.filter((id) => within(id, scope));
  const sheet = sheets.find(({ id }) => id === chosen?.id);
  // A sheet that was finished elsewhere or taken back leaves its card.
  const gone = !!documents.data && !!chosen?.id.startsWith('doc_') && !sheet;
  if (gone) setChosen(undefined);
  else if (!chosen && !listed && order[0]) setChosen({ id: order[0], asked: false });
  const decision = useSelectedDecision(ports, query.data, ofKind(chosen, 'dec_'));
  const choose = (id: string | undefined) => setChosen(id ? { id, asked: true } : undefined);

  /** Shows what the call talks about, within the area or topic that it stays with. */
  const follow = useCallback(
    (ref: string, only: string | undefined) => {
      setListed(false);
      const part = only === undefined ? undefined : partNamed(things(all, sheets, now), only);
      setView({ scope: part, chosen: { id: ref, asked: false } });
    },
    [all, sheets, now],
  );
  /** Opens a card from the list, also one outside the part that is walked through. */
  const open = (id: string) => {
    if (!within(id, scope)) setView({});
    setListed(false);
    choose(id);
  };
  /** Walks through one part, or through everything, and never moves to another by itself. */
  const narrowTo = (part: Scope | undefined) => {
    setListed(false);
    // A card that belongs to the part stays; else the first of the part comes.
    setView(({ chosen: card }) => ({
      scope: part,
      chosen: card && within(card.id, part) ? card : undefined,
    }));
  };
  /** After an answer the next card comes, unless the user has already moved on. */
  const answered = (id: string, walked: string[]) => {
    setGiven((ids) => [...ids.filter((other) => other !== id), id]);
    setView((view) => {
      if (view.chosen?.id !== id) return view;
      // The part may have been changed while the answer was on its way.
      const next = following(
        walked.filter((other) => other === id || within(other, view.scope)),
        id,
      );
      return { ...view, chosen: next ? { id: next, asked: true } : undefined };
    });
  };
  const lastGiven = [...given].reverse().find((id) => id.startsWith('dec_'));
  const last = all.find(({ id }) => id === lastGiven);
  const undo = (target: Decision) => {
    open(target.id);
    void answers.send(target.id, target.revision, { kind: 'revoke' }).then((accepted) => {
      if (accepted) setGiven((ids) => ids.filter((id) => id !== target.id));
    });
  };
  const shown = decision ?? sheet;
  const parts = partsOf(shown && placeOf(shown.id), gathered(waiting.overview));
  return {
    ...waiting,
    order,
    total: total.length,
    /** How many cards a walk through this part holds. */
    countIn: (part: Scope | undefined) => total.filter((id) => within(id, part)).length,
    decision,
    sheet,
    /** A text of a conversation that lies on the canvas, opened to be read. */
    artifact: ofKind(chosen, 'art_'),
    /** A dropped or pasted file that lies on the canvas, opened to be looked at. */
    file: ofKind(chosen, 'upl_'),
    asked: !!chosen?.asked,
    parts,
    scope,
    follow,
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

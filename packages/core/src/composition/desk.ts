import {
  InputError,
  InvalidInput,
  needsAnswer,
  stackRows,
  type CanvasPresent,
  type DatabasePort,
  type Decision,
  type DecisionAnswer,
  type DecisionShown,
  type Document,
} from '../contracts';
import type { Clock } from '../contracts';
import { DocumentMissing, type Documents } from '../canvas';
import { DecisionMissing, DecisionRefused, type Decisions } from '../decision';
import { DeskCalls, type DeskCallState, type Shown } from './desk-call';
import {
  decisionLineOf,
  decisionOf,
  sentOf,
  sheetLineOf,
  sheetOf,
  topOf,
  unshownOf,
} from './desk-view';

export interface DeskPorts {
  db: DatabasePort;
  clock: Clock;
  decisions: Decisions;
  documents: Documents;
  /** Whether the canvas preview is on. */
  on(): boolean;
  callSince(folder: string): string | undefined;
  /** Shows something on the screen of the call. */
  present(folder: string, refs: string[], data: CanvasPresent): void;
}

/** What the voice says in answer to a decision or a sheet. */
export interface DeskAnswer {
  option_ids?: string[] | undefined;
  values?: Record<string, string> | undefined;
  text?: string | undefined;
  kind?: 'question' | 'later' | undefined;
  until?: string | undefined;
  /** One value per tool call, so a repeated call answers once. */
  request_id: string;
}

/** How many sheets the state names; the rest comes with a list. */
const briefSheets = 3;
const listed = 20;
/** A folder with more waiting decisions than this is sorted over the newest ones. */
const mostPages = 20;
/** A page that has not said so for this long, such as one that lost its network, shows nothing. */
const shownForMs = 40_000;
const dayMs = 24 * 60 * 60 * 1000;

const matches = (
  scope: string | undefined,
  { area, topic }: { area?: string | undefined; topic?: string | undefined },
): boolean => !scope || [area, topic].some((name) => name?.toLowerCase() === scope.toLowerCase());

function byArea(decisions: Decision[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { content } of decisions) {
    const area = content.area ?? 'Other';
    counts[area] = (counts[area] ?? 0) + 1;
  }
  return counts;
}

/** Decisions and sheets of a working folder as a call reaches them. */
export class Desk {
  private readonly calls: DeskCalls;
  private readonly watchers = new Set<(id: string) => void>();
  constructor(private readonly ports: DeskPorts) {
    this.calls = new DeskCalls((folder) => ports.callSince(folder));
  }

  enabled(): boolean {
    return this.ports.on();
  }

  /** What waits, for the state of a call. Nothing while the preview is off or nothing waits. */
  brief(folder: string): object {
    if (!this.enabled()) return {};
    const call = this.calls.of(folder);
    const waiting = this.waiting(folder, call.scope);
    const sheets = this.sheets(folder, call.scope);
    const scope = call.scope ? { only: call.scope } : {};
    // The number now means this one, also when another of its series had it before. It was named,
    // not shown: an approval still has to be.
    const top = waiting[0];
    if (top?.number) call.numbers.set(String(top.number), top.id);
    // Only one decision, so that there is one thing to mistake; the others come with a list.
    return {
      ...((waiting.length || call.scope) && {
        decisions: {
          open: waiting.length,
          ...scope,
          ...(waiting[0] && {
            open_by_area: byArea(waiting),
            next: topOf(waiting[0]),
            others: 'status view decisions lists the others and shows an area or topic.',
            to_ask_the_sender:
              'answer with kind question and the caller’s words, for what this does not say.',
          }),
        },
      }),
      ...(sheets.length && {
        sheets: { open: sheets.length, next: sheets.slice(0, briefSheets).map(sheetLineOf) },
      }),
    };
  }

  /**
   * What waits for the user, the most urgent first, and that one on screen. A name narrows it to
   * one area or topic until the call ends; all lifts that.
   */
  list(folder: string, name?: string, offset = 0): object {
    const call = this.calls.of(folder);
    if (name !== undefined) {
      const scope = name.toLowerCase() === 'all' ? undefined : name;
      // A name that nothing of the folder carries, such as a misheard one, changes nothing.
      if (scope && !this.known(folder, scope))
        return { unknown: scope, waiting_elsewhere: this.names(folder) };
      call.scope = scope;
    }
    const waiting = this.waiting(folder, call.scope);
    const sheets = this.sheets(folder, call.scope);
    const first = offset ? undefined : waiting[0];
    const from = offset || 1;
    const end = from + listed;
    return {
      ...(call.scope && { only: call.scope }),
      open: waiting.length,
      ...(first && { first: this.show(folder, call, first) }),
      then: this.lines(folder, waiting.slice(from, end)),
      ...(waiting.length > end && { nextOffset: end }),
      sheets: sheets.slice(0, listed).map(sheetLineOf),
    };
  }

  /** Lines of a list. Under a number that several open decisions share, each keeps its ID. */
  private lines(folder: string, decisions: Decision[]) {
    const numbers = this.open(folder).map(({ number }) => number);
    return decisions.map((decision) => {
      const { number } = decision;
      return decisionLineOf(decision, numbers.indexOf(number) !== numbers.lastIndexOf(number));
    });
  }

  /**
   * One decision or sheet by ID or number, shown on screen. A sheet that is only a basis is read
   * to answer what the user asks and shows beside its question, never on its own.
   */
  read(folder: string, id: string, offset = 0): object {
    const found = this.find(folder, this.onCard(folder, id) ?? id);
    if ('question' in found) return this.show(folder, this.calls.of(folder), found.question);
    if (found.sheet.basis) return sheetOf(found.sheet, offset);
    const focus = this.focus(folder, this.calls.of(folder), found.sheet.id);
    this.ports.present(folder, [found.sheet.id], focus);
    return sheetOf(found.sheet, offset);
  }

  /** The answer of the user, spoken or typed in a call. A sheet is only seen. */
  answer(folder: string, id: string, input: DeskAnswer): object {
    // The decisions of a series share a number: it means the one that was last shown under it.
    // What the user sees on screen comes before what the call remembers.
    const named = this.onCard(folder, id) ?? this.calls.of(folder).numbers.get(id) ?? id;
    const found = this.find(folder, named);
    if ('sheet' in found) {
      if (found.sheet.basis)
        throw new InputError('This sheet is what a question rests on. Answer the question.');
      const { number, id: sheet } = found.sheet;
      this.ports.documents.finish(folder, { id: sheet });
      return { seen: number ?? sheet };
    }
    return this.decide(folder, found.question, input);
  }

  /** The browser tells which version of a decision is open on a visible page. */
  shown(folder: string, id: string, { revision, visible }: DecisionShown): void {
    const decision = this.ports.decisions.get(folder, id);
    const call = this.calls.of(folder);
    if (visible && decision.revision === revision) {
      const { fingerprint } = decision;
      const at = Date.parse(this.ports.clock.now());
      call.visible.set(id, { revision, fingerprint, at });
      for (const watcher of this.watchers) watcher(id);
    } else if (call.visible.get(id)?.revision === revision) call.visible.delete(id);
  }

  /** Calls back when a screen reports a decision as open. */
  onShown(watcher: (id: string) => void): () => void {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  }

  /** Whether the current version of a decision is open on a visible page. */
  onScreen(folder: string, id: string): boolean {
    return !!this.visible(this.calls.of(folder), this.ports.decisions.get(folder, id));
  }

  /** The card under this number that a visible page shows, the last reported one first. */
  private onCard(folder: string, number: string): string | undefined {
    const call = this.calls.of(folder);
    const shown = [...call.visible].sort(([, a], [, b]) => b.at - a.at);
    return shown.find(([id]) => {
      const decision = this.ports.decisions.get(folder, id);
      return String(decision.number) === number && !!this.visible(call, decision);
    })?.[0];
  }

  private decide(folder: string, decision: Decision, input: DeskAnswer): object {
    const call = this.calls.of(folder);
    // A card that is open on a visible page was shown as much as one that the voice asked for.
    const card = this.visible(call, decision);
    // It is the newer evidence, also after the call had given the model an older version.
    const known = card ?? call.given.get(decision.id);
    // An approval counts only for content that was shown or read aloud. Any other decision may be
    // answered by its number or subject before the call has shown it, and the answer can be changed.
    const unread =
      known === undefined
        ? decision.content.approval && 'This approval was not shown yet.'
        : known.revision !== decision.revision || known.fingerprint !== decision.fingerprint
          ? 'The question or its content has changed.'
          : undefined;
    if (unread) return this.unsent(folder, call, decision, unread);
    let answered: Decision;
    try {
      answered = this.ports.decisions.answer(
        folder,
        decision.id,
        this.entry(call, decision, input),
        'voice',
      );
    } catch (error) {
      if (!(error instanceof DecisionRefused)) throw error;
      return this.unsent(folder, call, error.decision, error.message);
    }
    if (answered.number) call.numbers.set(String(answered.number), answered.id);
    const following = this.following(folder, call, answered.id);
    // After the last one the screen comes to what was just answered.
    if (following.next === null) this.show(folder, call, answered);
    return {
      sent: sentOf(answered, input.kind),
      ...(known === undefined && { unshown: unshownOf(answered) }),
      ...following,
    };
  }

  private unsent(folder: string, call: DeskCallState, decision: Decision, reason: string): object {
    return {
      not_sent: `${reason} Nothing was answered. It is shown now: say what it is and ask the caller.`,
      decision: this.show(folder, call, decision),
    };
  }

  /** The next one, already on screen, or what is left elsewhere. */
  private following(
    folder: string,
    call: DeskCallState,
    done: string,
  ): { open: number; next: object | null; finished?: string; due_elsewhere?: object[] } {
    const waiting = this.waiting(folder, call.scope).filter(({ id }) => id !== done);
    const next = waiting[0];
    if (next) return { open: waiting.length, next: this.show(folder, call, next) };
    const soon = Date.parse(this.ports.clock.now()) + dayMs;
    const due = call.scope
      ? this.waiting(folder).filter(
          ({ id, content }) =>
            id !== done && content.deadline && Date.parse(content.deadline) <= soon,
        )
      : [];
    return {
      open: 0,
      next: null,
      ...(call.scope && { finished: call.scope }),
      ...(due.length && { due_elsewhere: this.lines(folder, due) }),
    };
  }

  private entry(call: DeskCallState, decision: Decision, input: DeskAnswer): DecisionAnswer {
    const { option_ids, values, text, until, request_id } = input;
    const kind = input.kind ?? 'answer';
    if (until && Number.isNaN(Date.parse(until)))
      throw new InvalidInput('until: must be an ISO 8601 time');
    const approving = kind === 'answer' && decision.content.form === 'approval';
    return {
      revision: decision.revision,
      kind,
      request_id,
      ...(option_ids?.length ? { option_ids } : {}),
      ...(values ? { values } : {}),
      ...(text ? { text } : {}),
      ...(until ? { until: new Date(until).toISOString() } : {}),
      ...(approving && {
        fingerprint: decision.fingerprint!,
        // Open when it was named or open now. A page hidden in between took nothing back.
        shown_by:
          call.given.get(decision.id)?.onScreen || this.visible(call, decision)
            ? 'screen'
            : 'read_aloud',
        shown_revision: decision.revision,
        shown_at: this.ports.clock.now(),
      }),
    };
  }

  /** Gives the model the whole decision and puts it on the screen of the call. */
  private show(folder: string, call: DeskCallState, decision: Decision) {
    const { id, revision, fingerprint, number } = decision;
    const onScreen = !!this.visible(call, decision);
    call.given.set(id, { revision, fingerprint, onScreen });
    if (number) call.numbers.set(String(number), id);
    this.ports.present(folder, [id], this.focus(folder, call, id));
    return decisionOf(decision, onScreen);
  }

  /** What a visible page shows of this version, as long as it keeps saying so. */
  private visible(call: DeskCallState, { id, revision, fingerprint }: Decision): Shown | undefined {
    const seen = call.visible.get(id);
    if (!seen || seen.revision !== revision || seen.fingerprint !== fingerprint) return;
    if (Date.parse(this.ports.clock.now()) - seen.at >= shownForMs) return;
    return { revision, fingerprint, onScreen: true };
  }

  private focus(folder: string, { scope }: DeskCallState, ref: string): CanvasPresent {
    const item = this.itemOf(folder, ref);
    return {
      action: 'focus',
      screen: 'call',
      ref,
      reason: 'discussed',
      ...(scope && { only: scope }),
      ...(item && { item }),
    };
  }

  private itemOf(folder: string, ref: string): CanvasPresent['item'] {
    const row = this.ports.db
      .query(
        `SELECT i.id FROM canvas_items i WHERE i.folder=?1 AND i.released_at IS NULL AND i.ref IN
        (?2, (SELECT series_key || coalesce('#' || series_edition,'') FROM decisions WHERE id=?2))`,
      )
      .get(folder, ref) as { id: CanvasPresent['item'] } | null;
    return row?.id;
  }

  private waiting(folder: string, scope?: string): Decision[] {
    const now = Date.parse(this.ports.clock.now());
    const waiting = this.open(folder).filter(
      (decision) => needsAnswer(decision, now) && matches(scope, decision.content),
    );
    // The order of the cards on screen.
    return stackRows(waiting).flatMap(({ members }) => members);
  }

  /** Every open decision, over the pages of the store, so that an old urgent one is not lost. */
  private open(folder: string): Decision[] {
    const found: Decision[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < mostPages; page++) {
      const { decisions, next } = this.ports.decisions.list(folder, ['open'], cursor);
      found.push(...decisions);
      cursor = next;
      if (!cursor) break;
    }
    return found;
  }

  private known(folder: string, scope: string): boolean {
    return this.ports.decisions
      .topics(folder, scope)
      .some(({ topic, area }) => matches(scope, { topic, area: area ?? undefined }));
  }

  private names(folder: string): string[] {
    const names = this.waiting(folder).flatMap(({ content }) => [content.area, content.topic]);
    return [...new Set(names.filter((name) => name !== undefined))];
  }

  private sheets(folder: string, scope?: string): Document[] {
    return this.ports.documents
      .list(folder, {})
      .documents.filter((sheet) => !sheet.basis && matches(scope, sheet));
  }

  /** The ID of the decision that the call last got under this number. */
  idOf(folder: string, ref: string): string {
    return this.calls.of(folder).numbers.get(ref) ?? ref;
  }

  /** A number names the first that waits under it, else what it names on the canvas. */
  private find(folder: string, id: string): { question: Decision } | { sheet: Document } {
    const ref = /^\d+$/.test(id) ? this.referenced(folder, Number(id)) : id;
    try {
      if (ref.startsWith('dec_')) return { question: this.ports.decisions.get(folder, ref) };
      if (ref.startsWith('doc_')) return { sheet: this.ports.documents.get(folder, ref) };
    } catch (error) {
      if (!(error instanceof DecisionMissing || error instanceof DocumentMissing)) throw error;
    }
    throw new InputError(`No decision or sheet ${id}. Use status with view decisions.`);
  }

  private referenced(folder: string, number: number): string {
    // The one that the state named: of a series the next in the order of the cards.
    const waiting = this.waiting(folder).find((decision) => decision.number === number);
    if (waiting) return waiting.id;
    const item = this.ports.db
      .query('SELECT ref FROM canvas_items WHERE folder=? AND number=? AND released_at IS NULL')
      .get(folder, number) as { ref: string } | null;
    if (!item) return String(number);
    if (/^(dec|doc)_/.test(item.ref)) return item.ref;
    const series = this.ports.db
      .query(
        `SELECT id FROM decisions
        WHERE folder=? AND series_key || coalesce('#' || series_edition,'')=?
        ORDER BY state<>'open', coalesce(snoozed_until,'')>?, position, created_at LIMIT 1`,
      )
      .get(folder, item.ref, this.ports.clock.now()) as { id: string } | null;
    return series?.id ?? item.ref;
  }
}

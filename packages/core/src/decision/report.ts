import type { Decision, DecisionReport, DecisionState } from '../contracts';
import { DecisionRefused, type Author, type DecisionStorage } from './base';
import { without, type DecisionRow, type DecisionValue } from './records';
import { checkReport, stable } from './rules';

type Kind = DecisionReport['kind'];
const live: DecisionState[] = ['open', 'clarifying', 'submitted', 'answered'];

function refuse(storage: DecisionStorage, row: DecisionRow, message: string): never {
  throw new DecisionRefused(message, storage.view(row, true));
}

/** The sender takes its question back. This is never an answer and never an approval. */
function close(storage: DecisionStorage, row: DecisionRow, input: DecisionReport): DecisionRow {
  if (row.state === 'closed') return row;
  if (row.state === 'done') refuse(storage, row, 'The decision is done');
  const { reason, superseded_by, text } = input;
  if (superseded_by) {
    if (superseded_by === row.id) refuse(storage, row, 'A decision cannot supersede itself');
    storage.require(row.folder, superseded_by);
  }
  storage.records.append(row, storage.now(), {
    kind: 'closed',
    revision: row.revision,
    reason: reason!,
    ...(text ? { text } : {}),
  });
  return storage.save({
    ...without(row, 'snoozedUntil'),
    state: 'closed',
    value: {
      ...row.value,
      closed_reason: reason!,
      ...(superseded_by ? { superseded_by } : {}),
      ...(text ? { report: text } : {}),
    },
  });
}

/** The state after a report on the current answer, or undefined when the report does not fit. */
function after(kind: Kind, state: DecisionState, answered: boolean): DecisionState | undefined {
  switch (kind) {
    case 'reply':
      return state === 'clarifying' ? 'open' : undefined;
    case 'confirmed':
      if (!live.includes(state)) return;
      return state === 'submitted' ? 'answered' : state;
    case 'rejected':
      return live.includes(state) ? 'open' : undefined;
    case 'done':
    case 'failed':
      return answered && (state === 'submitted' || state === 'answered') ? kind : undefined;
    case 'closed':
      return;
  }
}

/** What stays of the decision. A reply or a rejection asks the user again. */
function kept(value: DecisionValue, kind: Kind, text: string | undefined): DecisionValue {
  const next = { ...value, ...(text ? { report: text } : {}) };
  if (kind !== 'reply' && kind !== 'rejected') return next;
  return without(next, 'answer', 'sent');
}

function outcome(storage: DecisionStorage, row: DecisionRow, input: DecisionReport): DecisionRow {
  const { kind, entry, revision, text } = input;
  const { answer } = row.value;
  const current = answer === undefined ? undefined : storage.records.entry(answer);
  if (!current || entry !== answer || revision !== row.revision)
    refuse(storage, row, 'This is not the current answer');
  const state = after(kind, row.state, current.kind === 'answer');
  if (!state) refuse(storage, row, `${kind} does not fit a decision that is ${row.state}`);
  // Whoever reports on an answer has it.
  const read = storage.release(row, [current]);
  storage.records.append(row, storage.now(), {
    kind,
    revision: row.revision,
    entry: current.seq,
    ...(text ? { text } : {}),
  });
  const { snoozedUntil, ...rest } = read;
  return storage.save({
    ...rest,
    state,
    // A postponed question stays postponed until the sender asks again.
    ...(snoozedUntil && kind === 'confirmed' ? { snoozedUntil } : {}),
    value: kept(read.value, kind, text),
  });
}

/** What the sender of a decision says happened with it. */
export function reportDecision(
  storage: DecisionStorage,
  folder: string,
  id: string,
  input: DecisionReport,
  author: Author,
): Decision {
  checkReport(input);
  const work = () =>
    storage.ports.transaction(() => {
      const row = storage.require(folder, id, author.principal);
      const next =
        input.kind === 'closed' ? close(storage, row, input) : outcome(storage, row, input);
      return storage.view(next, true);
    });
  if (!input.request_id) return work();
  const scope = `decision:report:${author.principal}:${folder}`;
  return storage.ports.once(scope, input.request_id, stable({ id, input }), work);
}

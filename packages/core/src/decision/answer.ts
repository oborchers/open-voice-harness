import type { Decision, DecisionAnswer, DecisionState } from '../contracts';
import { DecisionRefused, type DecisionStorage } from './base';
import { without, type DecisionRow, type NewEntry } from './records';
import { checkAnswer, stable } from './rules';

const waiting: DecisionState[] = ['open', 'clarifying'];
const submitted: DecisionState[] = ['submitted', 'answered'];
/** An approval is final once submitted. Every other answer can be changed, also when done. */
const changeable: DecisionState[] = [...submitted, 'done'];

function refuse(storage: DecisionStorage, row: DecisionRow, message: string): never {
  throw new DecisionRefused(message, storage.view(row));
}

/** Whether the decision still takes this kind of answer. */
function admit(storage: DecisionStorage, row: DecisionRow, input: DecisionAnswer): void {
  const { form } = row.value.content;
  if (input.revision !== row.revision) refuse(storage, row, 'The question has changed');
  if (waiting.includes(row.state)) return;
  const open = form === 'approval' ? submitted : changeable;
  if (!open.includes(row.state)) refuse(storage, row, `The decision is ${row.state}`);
  if (input.kind === 'revoke') return;
  if (form === 'approval') refuse(storage, row, 'A submitted approval cannot be changed');
  if (input.kind !== 'answer') refuse(storage, row, 'Only a new answer changes a submitted one');
}

/** How the user knew what they approved. The check of an approval requires all three. */
function shown({ shown_by, shown_revision, shown_at }: DecisionAnswer) {
  return { shown_by: shown_by!, shown_revision: shown_revision!, shown_at: shown_at! };
}

type Channel = NonNullable<NewEntry['channel']>;

function entryOf(
  storage: DecisionStorage,
  row: DecisionRow,
  input: DecisionAnswer,
  channel: Channel,
): NewEntry {
  const { kind, option_ids, values, text, until } = input;
  const { content } = row.value;
  const fingerprint = kind === 'answer' ? storage.fingerprint(content) : undefined;
  return {
    kind,
    revision: row.revision,
    channel,
    answered_at: storage.now(),
    ...(option_ids ? { option_ids } : {}),
    ...(values ? { values } : {}),
    ...(text ? { text } : {}),
    ...(until && kind === 'later' ? { until } : {}),
    ...(fingerprint ? { fingerprint, ...shown(input) } : {}),
    ...(content.source_revision ? { source_revision: content.source_revision } : {}),
  };
}

/** Takes the current submission back while no agent has it. */
function revoke(storage: DecisionStorage, row: DecisionRow, input: DecisionAnswer): DecisionRow {
  const { answer, sent, content } = row.value;
  if (answer === undefined) refuse(storage, row, 'There is no answer to take back');
  if (sent)
    refuse(
      storage,
      row,
      content.form === 'approval'
        ? 'The approval was sent on and cannot be taken back'
        : 'An answer was sent on. Send a new answer to change it',
    );
  const held = storage.drop(row);
  storage.records.append(row, storage.now(), {
    ...entryOf(storage, row, input, 'hand'),
    ...(held ? { held } : {}),
  });
  const value = without(row.value, 'answer');
  return storage.save({ ...without(row, 'snoozedUntil'), state: 'open', value });
}

function nextState(row: DecisionRow, kind: DecisionAnswer['kind']): DecisionState {
  if (kind === 'question') return 'clarifying';
  if (kind === 'later') return 'open';
  return row.value.content.needs_confirmation ? 'submitted' : 'answered';
}

function submit(
  storage: DecisionStorage,
  row: DecisionRow,
  input: DecisionAnswer,
  channel: Channel,
): DecisionRow {
  const { content } = row.value;
  checkAnswer(content, input);
  const approving = input.kind === 'answer' && content.form === 'approval';
  if (approving && input.fingerprint !== storage.fingerprint(content))
    refuse(storage, row, 'The content to approve has changed');
  const replaces = replaced(storage, row, input);
  storage.drop(row);
  const answer = storage.records.append(row, storage.now(), {
    ...entryOf(storage, row, input, channel),
    ...(replaces ? { replaces } : {}),
  });
  return storage.save({
    ...without(row, 'snoozedUntil'),
    state: nextState(row, input.kind),
    ...(input.kind === 'later' && input.until ? { snoozedUntil: input.until } : {}),
    // A report on the answer before says nothing about this one.
    value: { ...without(row.value, 'report'), answer },
  });
}

/** The answer that the sender knows and that this one changes. */
function replaced(storage: DecisionStorage, row: DecisionRow, input: DecisionAnswer) {
  const { answer } = row.value;
  if (input.kind !== 'answer' || answer === undefined) return;
  const before = storage.records.entry(answer);
  if (before?.kind !== 'answer') return;
  return before.read ? before.seq : before.replaces;
}

/** The answer of the user, who alone answers. */
export function answerDecision(
  storage: DecisionStorage,
  folder: string,
  id: string,
  input: DecisionAnswer,
  channel: Channel,
): Decision {
  const work = () =>
    storage.ports.transaction(() => {
      const row = storage.require(folder, id);
      admit(storage, row, input);
      const next =
        input.kind === 'revoke'
          ? revoke(storage, row, input)
          : submit(storage, row, input, channel);
      return storage.view(next);
    });
  const scope = `decision:answer:${folder}`;
  return storage.ports.once(scope, input.request_id, stable({ id, input }), work);
}

import {
  InputError,
  type DecisionAnswer,
  type DecisionForm,
  type DecisionPut,
  type DecisionReport,
} from '../contracts';

/** Rules that the schema cannot state, by form and kind. */
function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}
const unique = (ids: string[]) => new Set(ids).size === ids.length;

/** The form of a question that names none. Without options it is an open question. */
export function formOf({ form, approval, fields, options }: DecisionPut): DecisionForm {
  if (form) return form;
  if (approval) return 'approval';
  return fields && !options ? 'fields' : 'choice';
}

export function checkPut(input: DecisionPut): void {
  const { form, options, fields, approval } = input;
  must(!options || unique(options.map(({ id }) => id)), 'Option IDs must differ');
  must(form !== 'fields' || fields, 'The form fields needs fields');
  must(!fields || unique(fields.map(({ id }) => id)), 'Field IDs must differ');
  must(
    (form === 'approval') === Boolean(approval),
    'approval belongs to the form approval, which needs it',
  );
  must(
    form !== 'approval' || (options?.length ?? 0) >= 2,
    'approval needs at least two options, one that approves and one that does not',
  );
  must(
    form !== 'approval' || options?.some(({ approves }) => !approves),
    'approval needs an option that does not approve',
  );
}

function checkChoice(content: DecisionPut, answer: DecisionAnswer): void {
  const chosen = answer.option_ids ?? [];
  const known = new Set(content.options?.map(({ id }) => id));
  must(
    chosen.every((id) => known.has(id)),
    'Unknown option',
  );
  const values = Object.keys(answer.values ?? {});
  const fields = new Set(content.fields?.map(({ id }) => id));
  must(
    values.every((id) => fields.has(id)),
    'Unknown field',
  );
  if (content.form === 'approval') return checkApproval(answer, chosen);
  if (content.form === 'action') return;
  must(content.form === 'multiple' || chosen.length <= 1, 'Choose one option or write text');
  // Words of the user answer every question, also one with options or fields.
  must(chosen.length || values.length || answer.text, missing(content));
}

function missing({ form, options }: DecisionPut): string {
  if (form === 'fields') return 'Fill in the fields or write text';
  if (!options) return 'Write an answer';
  return form === 'multiple' ? 'Choose options or write text' : 'Choose one option or write text';
}

function checkApproval(answer: DecisionAnswer, chosen: string[]): void {
  must(chosen.length === 1, 'An approval takes one option');
  must(
    answer.shown_by && answer.shown_at && answer.shown_revision === answer.revision,
    'An approval says how this version was shown: shown_by, shown_revision and shown_at',
  );
}

export function checkAnswer(content: DecisionPut, answer: DecisionAnswer): void {
  if (answer.kind === 'answer') checkChoice(content, answer);
  if (answer.kind === 'question') must(answer.text?.trim(), 'A question needs text');
}

export function checkReport(report: DecisionReport): void {
  const { kind, reason, text } = report;
  if (kind !== 'closed') {
    must(report.entry && report.revision, `${kind} names the entry and the revision of the answer`);
    must(!reason && !report.superseded_by, 'Only closed takes a reason');
    must((kind !== 'reply' && kind !== 'rejected') || text?.trim(), `${kind} needs text`);
    return;
  }
  must(reason, 'closed needs a reason');
  must(
    (reason === 'superseded') === Boolean(report.superseded_by),
    'superseded_by belongs to the reason superseded, which needs it',
  );
  must(
    reason !== 'answered_elsewhere' || text?.trim(),
    'answered_elsewhere needs the words in text',
  );
}

/** The same JSON for the same content, whatever the order of its keys. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

/**
 * What the user reads to answer. A change of it is a new version of the question; labels such as the
 * topic, the place in a series or the version of the sender are not.
 */
export function asked(content: DecisionPut): string {
  const { form, question, context, details, options, fields } = content;
  const { recommendation, recommended, refs, approval } = content;
  const confirmation = content.needs_confirmation ?? false;
  return stable({
    form,
    question,
    context,
    details,
    options,
    fields,
    recommendation,
    recommended,
    refs,
    approval,
    confirmation,
  });
}

import {
  InputError,
  type DecisionAnswer,
  type DecisionPut,
  type DecisionReport,
} from '../contracts';

/** Rules that the schema cannot state, by form and kind. */
function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}
const unique = (ids: string[]) => new Set(ids).size === ids.length;

const optionForms = new Set(['choice', 'multiple', 'approval', 'action']);

export function checkPut(input: DecisionPut): void {
  const { form, options, fields, approval } = input;
  must(form !== 'choice' && form !== 'multiple' ? true : options, `${form} needs options`);
  must(!options || optionForms.has(form), 'options do not fit this form');
  must(!options || unique(options.map(({ id }) => id)), 'Option IDs must differ');
  must(
    !input.recommended || options?.some(({ id }) => id === input.recommended),
    'recommended names one of the options',
  );
  must(
    (form === 'fields') === Boolean(fields),
    'fields belong to the form fields, which needs them',
  );
  must(!fields || unique(fields.map(({ id }) => id)), 'Field IDs must differ');
  must(
    (form === 'approval') === Boolean(approval),
    'approval belongs to the form approval, which needs it',
  );
  must(
    form !== 'approval' || (options?.length ?? 0) >= 2,
    'approval needs at least two options, one that approves and one that does not',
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
  switch (content.form) {
    case 'choice':
      must(
        chosen.length === 1 || (!chosen.length && answer.text),
        'Choose one option or write text',
      );
      return;
    case 'multiple':
      must(chosen.length || answer.text, 'Choose options or write text');
      return;
    case 'fields':
      must(values.length, 'Fill in the fields');
      return;
    case 'approval':
      must(chosen.length === 1, 'An approval takes one option');
      must(
        answer.shown_by && answer.shown_at && answer.shown_revision === answer.revision,
        'An approval says how this version was shown: shown_by, shown_revision and shown_at',
      );
      return;
    case 'action':
      return;
  }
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
  const { form, question, context, options, fields, refs, approval } = content;
  const { recommendation, recommended } = content;
  const confirmation = content.needs_confirmation ?? false;
  return stable({
    form,
    question,
    context,
    options,
    fields,
    recommendation,
    recommended,
    refs,
    approval,
    confirmation,
  });
}

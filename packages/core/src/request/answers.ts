import { Conflict } from '../kernel-errors';
import { InputError } from '../contracts';
import type { JsonValue, PendingInput, RequestAnswer, TranscriptEntry } from '../contracts';

export class RequestAnswerConflict extends Conflict {
  constructor(readonly choice: string) {
    super(`Already answered: ${choice}`);
  }
}

export function sameAnswer(
  input: PendingInput,
  accepted: RequestAnswer,
  submitted: RequestAnswer | undefined,
  answer: RequestAnswer,
): RequestAnswer {
  if (answer.outcome === 'timeout') return structuredClone(accepted);
  if (accepted.outcome === 'timeout') throw new InputError('Request expired');
  if (!sameChoice(submitted ?? accepted, answer))
    throw new RequestAnswerConflict(describeChoice(input, accepted));
  return structuredClone(accepted);
}

export function validateAnswer(input: PendingInput, answer: RequestAnswer): void {
  if (answer.outcome !== 'answered') return;
  if (
    (input.kind === 'permission' || input.options.length > 0) &&
    !input.options.some((option) => option.id === answer.optionId) &&
    !(input.kind === 'input' && answer.optionId === undefined && typeof answer.text === 'string')
  )
    throw new InputError('Unknown option ID');
  if (!input.options.length && answer.text === undefined && answer.content === undefined)
    throw new InputError('Answer required');
  const schema =
    typeof input.details === 'object' && input.details && !Array.isArray(input.details)
      ? input.details['requestedSchema']
      : undefined;
  if (schema) validateForm(schema, answer.content);
}

export function declineAnswer(input: PendingInput, answer: RequestAnswer): RequestAnswer {
  if (input.kind !== 'permission' || answer.outcome !== 'declined') return structuredClone(answer);
  const reject = input.options.find((option) => option.kind === 'reject_once');
  if (!reject) throw new InputError('No single-use rejection option; select an exact option');
  return { ...answer, outcome: 'answered', optionId: reject.id };
}

function sameChoice(left: RequestAnswer, right: RequestAnswer): boolean {
  return (
    left.outcome === right.outcome &&
    left.optionId === right.optionId &&
    (left.scope ?? 'once') === (right.scope ?? 'once') &&
    left.text === right.text &&
    orderedContent(left.content) === orderedContent(right.content)
  );
}

function orderedContent(content: JsonValue | undefined): string | undefined {
  return JSON.stringify(content, (_key, value: JsonValue) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
}

function describeChoice(input: PendingInput, answer: RequestAnswer): string {
  const option = input.options.find(({ id }) => id === answer.optionId);
  if (option) {
    const scope = answer.scope;
    return scope && scope !== 'once' ? `${option.label} (${scope})` : option.label;
  }
  return answer.text ?? JSON.stringify(answer.content) ?? answer.outcome;
}

function validateForm(schema: unknown, content: unknown): void {
  const spec = asObject(schema),
    value = asObject(content),
    props = asObject(spec['properties']);
  if (!content || typeof content !== 'object' || Array.isArray(content))
    throw new InputError('Form object required');
  const required = Array.isArray(spec['required']) ? spec['required'] : [];
  if (required.some((key) => typeof key === 'string' && value[key] === undefined))
    throw new InputError('Required form field missing');
  for (const [key, field] of Object.entries(value)) {
    if (!props[key]) throw new InputError('Unknown form field');
    validateField(asObject(props[key]), field);
  }
}
function validateField(rule: { [key: string]: unknown }, field: unknown): void {
  if (rule['type'] !== 'array') {
    if (!matches(rule, field)) throw new InputError('Invalid form field');
    return;
  }
  const items = asObject(rule['items']);
  if (
    !Array.isArray(field) ||
    field.length < Number(rule['minItems'] ?? 0) ||
    field.length > Number(rule['maxItems'] ?? Infinity) ||
    field.some((item) => !matches(items, item))
  )
    throw new InputError('Invalid form array');
}
export function asObject(value: unknown): { [key: string]: unknown } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : {};
}
/** The value lists of a selection: `enum`, and `oneOf` or `anyOf` entries that each fix a value. */
function choiceLists(rule: { [key: string]: unknown }): unknown[][] {
  const lists: unknown[][] = Array.isArray(rule['enum']) ? [rule['enum']] : [];
  for (const union of [rule['oneOf'], rule['anyOf']])
    if (Array.isArray(union) && union.every((entry) => 'const' in asObject(entry)))
      lists.push(union.map((entry) => asObject(entry)['const']));
  return lists;
}
function matches(rule: { [key: string]: unknown }, value: unknown): boolean {
  const type = rule['type'];
  const lists = choiceLists(rule);
  // The items of a titled multi-select name no type, only their choices.
  if (type === undefined ? !lists.length : !ofType(type, value)) return false;
  return lists.every((list) => list.includes(value));
}
function ofType(type: unknown, value: unknown): boolean {
  return type === 'integer' ? Number.isInteger(value) : typeof value === type;
}

export function needsVoiceConfirmation(input: PendingInput, value: RequestAnswer): boolean {
  return (
    value.outcome === 'answered' &&
    ((input.correlationId === 'approval-mode:auto' && value.optionId === 'confirm-auto') ||
      (input.correlationId.startsWith('builtin-tool:') && value.optionId === 'allow'))
  );
}
export function hasVoiceConfirmation(input: PendingInput, history: TranscriptEntry[]): boolean {
  const after = asObject(input.details)['afterSequence'];
  const readback = history.find(
    (entry) =>
      typeof after === 'number' &&
      entry.sequence > after &&
      entry.role === 'assistant' &&
      entry.origin === 'voice',
  );
  return (
    !!readback &&
    history.some(
      (entry) =>
        entry.sequence > readback.sequence &&
        entry.role === 'user' &&
        (input.correlationId === 'approval-mode:auto' || entry.origin === 'voice') &&
        entry.hearing === 'received',
    )
  );
}

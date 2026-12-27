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
  const fields = Object.keys(props);
  if (!content || typeof content !== 'object' || Array.isArray(content))
    throw new InputError(`Form object required. Fields: ${listed(fields)}.`);
  const required: unknown[] = Array.isArray(spec['required']) ? spec['required'] : [];
  const missing = required.find((key) => typeof key === 'string' && value[key] === undefined);
  if (typeof missing === 'string')
    throw new InputError(`Required form field ${shown(missing)} missing. ${help(spec, missing)}`);
  for (const [key, field] of Object.entries(value)) {
    if (!props[key])
      throw new InputError(`Unknown form field ${shown(key)}. Fields: ${listed(fields)}.`);
    const rule = asObject(props[key]);
    if (!fits(rule, field)) {
      const kind = rule['type'] === 'array' ? 'array' : 'field';
      throw new InputError(`Invalid form ${kind} ${shown(key)}. ${help(spec, key)}`);
    }
  }
}
function fits(rule: { [key: string]: unknown }, field: unknown): boolean {
  if (rule['type'] !== 'array') return matches(rule, field);
  const items = asObject(rule['items']);
  return (
    Array.isArray(field) &&
    field.length >= Number(rule['minItems'] ?? 0) &&
    field.length <= Number(rule['maxItems'] ?? Infinity) &&
    field.every((item) => matches(items, item))
  );
}
/** Names and values of a form are the asker's material. They are quoted as data and cut. */
function shown(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}
function listed(values: unknown[]): string {
  const first = values.slice(0, 10).map(shown).join(', ');
  return values.length > 10 ? `${first} and ${values.length - 10} more` : first;
}
/** What a field takes, so that a model or a user can correct an answer. */
function help(spec: { [key: string]: unknown }, key: string): string {
  const rule = asObject(asObject(spec['properties'])[key]);
  const many = rule['type'] === 'array';
  const choices = choiceLists(many ? asObject(rule['items']) : rule)[0];
  if (!choices) return `It takes a value of type ${shown(rule['type'])}.`;
  const takes = many ? `Give a list${counts(rule)} from` : 'Allowed values';
  return `${takes}: ${listed(choices)}.${ownAnswer(spec, key)}`;
}
function counts({ minItems, maxItems }: { [key: string]: unknown }): string {
  const bounds = [
    typeof minItems === 'number' ? `at least ${minItems}` : '',
    typeof maxItems === 'number' ? `at most ${maxItems}` : '',
  ].filter(Boolean);
  return bounds.length ? ` of ${bounds.join(' and ')}` : '';
}
/** The written field beside a selection, named after it by the agents that offer one. */
function ownAnswer(spec: { [key: string]: unknown }, key: string): string {
  const written = Object.entries(asObject(spec['properties']))
    .filter(
      ([, rule]) => asObject(rule)['type'] === 'string' && !choiceLists(asObject(rule)).length,
    )
    .map(([name]) => name);
  const beside = written.filter((name) => name.startsWith(`${key}_`));
  const names = beside.length ? beside : written;
  if (!names.length) return '';
  const kept =
    Array.isArray(spec['required']) && spec['required'].includes(key)
      ? ` ${shown(key)} still needs one of its values.`
      : '';
  return ` Put an own answer in the free text field ${listed(names)}, not here.${kept}`;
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

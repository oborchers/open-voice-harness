import type { JsonValue } from '@ovh/core/contracts';
import { fields, list, text } from './json';

interface FormOption {
  value: JsonValue;
  label: string;
  detail: string;
}
export interface FormField {
  key: string;
  label: string;
  detail: string;
  /** Pick one, pick several, or write. */
  kind: 'one' | 'many' | 'text';
  options: FormOption[];
  required: boolean;
  min: number;
  max: number;
}
/** What the user has picked and written, by field. */
export type FormDraft = Record<string, { picked: number[]; written: string }>;

/** The titled entries of `oneOf` or `anyOf`, else the values of `enum`. */
function options(rule: Record<string, unknown>): FormOption[] {
  const titled = list(rule['oneOf'] ?? rule['anyOf']).filter((entry) => 'const' in entry);
  if (titled.length)
    return titled.map((entry) => ({
      value: entry['const'] as JsonValue,
      label: text(entry['title']) || String(entry['const']),
      detail: text(entry['description']),
    }));
  const names = Array.isArray(rule['enumNames']) ? rule['enumNames'] : [];
  const values = Array.isArray(rule['enum']) ? (rule['enum'] as JsonValue[]) : [];
  return values.map((value, index) => ({
    value,
    label: String(names[index] ?? value),
    detail: '',
  }));
}
function formField(key: string, value: unknown, required: unknown[]): FormField | undefined {
  const rule = fields(value);
  const many = rule['type'] === 'array';
  const choices = options(many ? fields(rule['items']) : rule);
  if (!choices.length && rule['type'] !== 'string') return undefined;
  return {
    key,
    label: text(rule['title']) || key,
    detail: text(rule['description']),
    kind: many ? 'many' : choices.length ? 'one' : 'text',
    options: choices,
    required: required.includes(key),
    min: Number(rule['minItems'] ?? 0),
    max: Number(rule['maxItems'] ?? Infinity),
  };
}
/** A form with a selection, when the screen can show every one of its fields. */
export function formFields(schema: unknown): FormField[] | undefined {
  const required = fields(schema)['required'];
  const all = Object.entries(fields(fields(schema)['properties'])).map(([key, value]) =>
    formField(key, value, Array.isArray(required) ? required : []),
  );
  const shown = all.filter((field) => field !== undefined);
  return shown.length === all.length && shown.some((field) => field.kind !== 'text')
    ? shown
    : undefined;
}
function filled(field: FormField, draft: FormDraft[string] | undefined): JsonValue | undefined {
  if (field.kind === 'text') return draft?.written.trim() || undefined;
  const picked = field.options.filter((_, index) => draft?.picked.includes(index));
  if (field.kind === 'one') return picked[0]?.value;
  // A required list without a minimum may be answered with nothing picked.
  const empty = field.required && !field.min;
  return picked.length || empty ? picked.map((option) => option.value) : undefined;
}
/** The answer to send, or nothing while it is empty, incomplete or outside the counts. */
export function formContent(
  form: FormField[],
  draft: FormDraft,
): Record<string, JsonValue> | undefined {
  const content: Record<string, JsonValue> = {};
  for (const field of form) {
    const value = filled(field, draft[field.key]);
    if (value === undefined) {
      if (field.required) return undefined;
      continue;
    }
    if (Array.isArray(value) && (value.length < field.min || value.length > field.max))
      return undefined;
    content[field.key] = value;
  }
  return Object.keys(content).length ? content : undefined;
}

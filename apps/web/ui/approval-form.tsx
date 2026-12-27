import { useId, useState } from 'react';
import type { UserRequestAnswer } from '@ovh/core/contracts';
import { formContent } from '../state/forms';
import type { FormDraft, FormField } from '../state/forms';
import { Button } from './button';

/** Picks and text survive closing the task list until they are sent. */
const drafts = new Map<string, FormDraft>();
type Entry = FormDraft[string];

function limit({ min, max }: FormField): string {
  const upTo = Number.isFinite(max) ? `up to ${max}` : '';
  if (min <= 1) return upTo && `Choose ${upTo}`;
  return upTo ? `Choose ${min} to ${max}` : `Choose at least ${min}`;
}
function toggled(field: FormField, picked: number[], index: number): number[] {
  if (field.kind === 'one') return [index];
  return picked.includes(index) ? picked.filter((item) => item !== index) : [...picked, index];
}

function Choice({
  field,
  entry,
  change,
}: {
  field: FormField;
  entry: Entry;
  change: (next: Entry) => void;
}) {
  const name = useId();
  const hint = [field.detail, limit(field)].filter(Boolean);
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium wrap-anywhere">{field.label}</legend>
      {hint.map((line) => (
        <p key={line} className="text-xs text-muted wrap-anywhere">
          {line}
        </p>
      ))}
      {field.options.map((option, index) => (
        <label
          key={index}
          className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-line bg-bg px-3 py-1.5 has-checked:border-accent has-checked:bg-soft"
        >
          <input
            type={field.kind === 'many' ? 'checkbox' : 'radio'}
            name={name}
            className="size-4 shrink-0 accent-accent"
            checked={entry.picked.includes(index)}
            onChange={() => change({ ...entry, picked: toggled(field, entry.picked, index) })}
          />
          <span className="min-w-0 text-sm wrap-anywhere">
            {option.label}
            {option.detail && option.detail !== option.label && (
              <span className="block text-xs text-muted">{option.detail}</span>
            )}
          </span>
        </label>
      ))}
      {field.kind === 'one' && !field.required && (
        <Button
          variant="ghost"
          disabled={!entry.picked.length}
          onClick={() => change({ ...entry, picked: [] })}
        >
          Clear choice
        </Button>
      )}
    </fieldset>
  );
}

function Written({
  field,
  entry,
  change,
}: {
  field: FormField;
  entry: Entry;
  change: (next: Entry) => void;
}) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className="block text-sm font-medium wrap-anywhere">{field.label}</span>
      {field.detail && (
        <span className="block text-xs text-muted wrap-anywhere">{field.detail}</span>
      )}
      <textarea
        rows={2}
        value={entry.written}
        onChange={(event) => change({ ...entry, written: event.target.value })}
        className="block w-full resize-none rounded-lg border border-line bg-bg px-3 py-2 text-base text-ink"
      />
    </label>
  );
}

/** A question with a selection: one or several choices, and what is written beside them. */
export function ApprovalForm({
  id,
  form,
  answer,
}: {
  id: string;
  form: FormField[];
  answer: (value: UserRequestAnswer) => Promise<void>;
}) {
  const [draft, write] = useState<FormDraft>(() => drafts.get(id) ?? {});
  const [state, setState] = useState<'ready' | 'sending' | 'failed'>('ready');
  const content = formContent(form, draft);
  const change = (key: string, entry: Entry) => {
    const next = { ...draft, [key]: entry };
    drafts.set(id, next);
    write(next);
  };
  const submit = () => {
    if (!content || state === 'sending') return;
    setState('sending');
    const requestId = id as UserRequestAnswer['requestId'];
    void answer({ requestId, outcome: 'answered', content })
      .then(() => drafts.delete(id))
      .catch(() => setState('failed'));
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {form.map((field) => {
        const Field = field.kind === 'text' ? Written : Choice;
        return (
          <Field
            key={field.key}
            field={field}
            entry={draft[field.key] ?? { picked: [], written: '' }}
            change={(entry) => change(field.key, entry)}
          />
        );
      })}
      <Button
        type="submit"
        variant="primary"
        className="w-full sm:w-auto sm:self-start"
        disabled={!content || state === 'sending'}
      >
        Send answer
      </Button>
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          The answer was not accepted. Reload and check the request.
        </p>
      )}
    </form>
  );
}

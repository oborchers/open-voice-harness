import { useState } from 'react';
import type { Decision, DecisionOption } from '@ovh/core/contracts';
import { Button } from '../button';
import { cn } from '../cn';
import { recommendedOption } from './model';
import type { Answering, Draft } from './use-decisions';

export interface FormProps {
  decision: Decision;
  draft: Draft;
  write: (draft: Draft) => void;
  send: (answer: Answering) => void;
  /** An answer is on its way, or the shown question is out of date. */
  busy: boolean;
  /** The note field was asked for from outside the form, which then has no key of its own for it. */
  adding?: boolean;
}

export const inputStyle =
  'w-full rounded-xl border border-line bg-raise px-3 py-2.5 text-base text-ink placeholder:text-muted';

/** One option of the sender: its letter, its name and what it means. */
function OptionText({ option, main }: { option: DecisionOption; main?: boolean }) {
  return (
    <>
      <span className="w-5 shrink-0 font-semibold">{option.id}</span>
      <span className="min-w-0 flex-1 text-left break-words whitespace-normal">
        {option.label}
        {main && <span className="sr-only"> (recommended)</span>}
        {option.detail && (
          <span className={cn('block text-sm', main ? 'opacity-80' : 'text-muted')}>
            {option.detail}
          </span>
        )}
      </span>
    </>
  );
}

function withNote(note: string): Answering {
  const text = note.trim();
  return { kind: 'answer', ...(text ? { text } : {}) };
}

/** One tap on an option answers. An approval names the content that was shown. */
function Options({ decision, draft, send, busy }: FormProps) {
  const { options = [], form } = decision.content;
  const answer = (id: string): Answering => ({
    ...withNote(draft.note),
    option_ids: [id],
    ...(form === 'approval' && decision.fingerprint ? { fingerprint: decision.fingerprint } : {}),
  });
  const main = recommendedOption(decision.content);
  return options.map((option) => (
    <Button
      key={option.id}
      variant={option.id === main ? 'primary' : 'outline'}
      className="h-auto min-h-14 w-full justify-start rounded-2xl px-4 py-2 text-base"
      disabled={busy}
      onClick={() => send(answer(option.id))}
    >
      <OptionText option={option} main={option.id === main} />
    </Button>
  ));
}

/** The one button that sends what was picked or filled in. */
function SendKey({
  disabled,
  onClick,
  variant = 'primary',
  children = 'Send answer',
}: {
  disabled: boolean;
  onClick: () => void;
  variant?: 'primary' | 'outline';
  children?: string;
}) {
  return (
    <Button variant={variant} className="min-h-14 w-full" disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
}

function Several({ decision, draft, write, send, busy }: FormProps) {
  const { options = [] } = decision.content;
  const toggle = (id: string, on: boolean) => {
    const picked = on ? [...draft.picked, id] : draft.picked.filter((other) => other !== id);
    write({ ...draft, picked });
  };
  const picked = options.map(({ id }) => id).filter((id) => draft.picked.includes(id));
  return (
    <>
      {options.map((option) => (
        <label
          key={option.id}
          className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border border-line bg-raise px-4 py-2 text-base"
        >
          <input
            type="checkbox"
            className="size-5 shrink-0 accent-accent"
            checked={draft.picked.includes(option.id)}
            onChange={(event) => toggle(option.id, event.currentTarget.checked)}
          />
          <OptionText option={option} />
        </label>
      ))}
      <SendKey
        disabled={busy || (!picked.length && !draft.note.trim())}
        onClick={() => send({ ...withNote(draft.note), option_ids: picked })}
      />
    </>
  );
}

function Fields({ decision, draft, write, send, busy }: FormProps) {
  const { fields = [] } = decision.content;
  const value = (id: string, start = '') => draft.values[id] ?? start;
  const values = Object.fromEntries(
    fields.map((field) => [field.id, value(field.id, field.value)]),
  );
  const filled = Object.values(values).some((text) => text.trim());
  return (
    <>
      {fields.map((field) => (
        <label key={field.id} className="block text-sm font-medium">
          {field.label}
          {field.detail && <span className="block font-normal text-muted">{field.detail}</span>}
          <textarea
            rows={1}
            className={`mt-1 field-sizing-content ${inputStyle}`}
            value={values[field.id]}
            onChange={(event) =>
              write({
                ...draft,
                values: { ...draft.values, [field.id]: event.currentTarget.value },
              })
            }
          />
        </label>
      ))}
      <SendKey
        disabled={busy || !filled}
        onClick={() => send({ ...withNote(draft.note), values })}
      />
    </>
  );
}

/** What the form of the question asks for. */
function Choices(props: FormProps) {
  const { form, options } = props.decision.content;
  if (form === 'multiple') return <Several {...props} />;
  if (form === 'fields') return <Fields {...props} />;
  const { draft, send, busy } = props;
  if (options?.length)
    return (
      <>
        <Options {...props} />
        {/* A choice may also be answered in the user's own words. */}
        {form === 'choice' && draft.note.trim() && (
          <SendKey
            variant={recommendedOption(props.decision.content) ? 'outline' : 'primary'}
            disabled={busy}
            onClick={() => send(withNote(draft.note))}
          >
            Send the note without an option
          </SendKey>
        )}
      </>
    );
  const done = form === 'action';
  return (
    <SendKey
      disabled={busy || (!done && !draft.note.trim())}
      onClick={() => send(withNote(draft.note))}
    >
      {done ? 'Mark as done' : 'Send answer'}
    </SendKey>
  );
}

/** The answer to a question, with words of the user beside it where they want to add some. */
export function AnswerForm(props: FormProps) {
  const { decision, draft, write, adding: asked } = props;
  const { form, options } = decision.content;
  // Without options the words are the answer, so the field is there at once.
  const needed = form === 'choice' && !options?.length;
  const [added, setAdding] = useState(false);
  const shown = needed || added || asked || !!draft.note;
  return (
    <div className="flex flex-col gap-2">
      {shown ? (
        <textarea
          rows={2}
          aria-label="Note"
          placeholder={needed ? 'Your answer' : 'Note to send with your answer'}
          className={inputStyle}
          value={draft.note}
          onChange={(event) => write({ ...draft, note: event.currentTarget.value })}
        />
      ) : (
        asked === undefined && (
          <Button variant="ghost" className="self-start" onClick={() => setAdding(true)}>
            Add a note
          </Button>
        )
      )}
      <Choices {...props} />
    </div>
  );
}

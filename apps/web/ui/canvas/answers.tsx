import { useState, type ReactNode } from 'react';
import { Button } from '../button';
import { AnswerForm, inputStyle, type FormProps } from './answer-form';
import { laterTimes } from './model';

/** What is open below the answers: the times of "Later" or the question back. */
export type Panel = 'later' | 'ask' | undefined;

export interface ControlsProps extends FormProps {
  panel: Panel;
  setPanel: (panel: Panel) => void;
  /** The way to the question before and after. */
  steps: ReactNode;
}

/** "Later" offers a few times. Without one it stays put off until the user takes it up. */
function Later({ send, busy }: Pick<FormProps, 'send' | 'busy'>) {
  const until = laterTimes(Date.now());
  return (
    <div role="group" aria-label="Put off" className="flex flex-wrap gap-2">
      {until.map((time) => (
        <Button
          key={time.label}
          disabled={busy}
          onClick={() => send({ kind: 'later', until: time.until })}
        >
          {time.label}
        </Button>
      ))}
      <Button disabled={busy} onClick={() => send({ kind: 'later' })}>
        Without a time
      </Button>
    </div>
  );
}

function AskBack({ draft, write, send, busy }: FormProps) {
  return (
    <div className="flex flex-col gap-2">
      <textarea
        rows={2}
        autoFocus
        aria-label="Your question"
        placeholder="What do you need to know?"
        className={inputStyle}
        value={draft.question}
        onChange={(event) => write({ ...draft, question: event.currentTarget.value })}
      />
      <Button
        disabled={busy || !draft.question.trim()}
        onClick={() => send({ kind: 'question', text: draft.question.trim() })}
      >
        Send question
      </Button>
    </div>
  );
}

const quiet = 'h-11 px-2.5';

/** The form with the quiet ways to not answer yet. */
function Open(props: ControlsProps) {
  const { panel, setPanel, steps } = props;
  const key = (name: NonNullable<Panel>, label: string) => (
    <Button
      variant="ghost"
      className={quiet}
      aria-expanded={panel === name}
      onClick={() => setPanel(panel === name ? undefined : name)}
    >
      {label}
    </Button>
  );
  return (
    <>
      <AnswerForm {...props} />
      <div className="flex flex-wrap items-center">
        {key('later', 'Later')}
        {key('ask', 'Ask back')}
        {steps}
      </div>
      {panel === 'later' && <Later {...props} />}
      {panel === 'ask' && <AskBack {...props} />}
    </>
  );
}

/** An answer that the sender still has to carry out. An approval is never changed, only cancelled. */
function Answered(props: FormProps) {
  const { decision, draft, write, send, busy } = props;
  const [changing, setChanging] = useState(false);
  /** The change starts from what was answered, unless something new was already begun. */
  const change = () => {
    const { text = '', option_ids: picked = [], values = {} } = decision.answer ?? {};
    const begun = draft.note || draft.picked.length || Object.keys(draft.values).length;
    if (!begun) write({ ...draft, note: text, picked: [...picked], values });
    setChanging(true);
  };
  if (decision.content.form !== 'approval')
    return changing ? (
      <AnswerForm {...props} />
    ) : (
      <Button className="self-start" onClick={change}>
        Change answer
      </Button>
    );
  if (decision.passed_on)
    return <p className="text-sm text-muted">The agent has your answer. There is no way back.</p>;
  return (
    <Button className="self-start" disabled={busy} onClick={() => send({ kind: 'revoke' })}>
      Cancel before it is sent on
    </Button>
  );
}

/** The keys that fit where the decision stands. */
export function Controls(props: ControlsProps) {
  const { state, content, answer } = props.decision;
  const open = state === 'open' || state === 'clarifying';
  // Work that is done may still get another answer. An approval is over.
  const answered =
    state === 'submitted' ||
    state === 'answered' ||
    (state === 'done' && !!answer && content.form !== 'approval');
  if (!open)
    return (
      <>
        {answered && <Answered {...props} />}
        <div className="flex">{props.steps}</div>
      </>
    );
  return (
    <>
      {content.form === 'approval' && (
        <p className="text-sm font-semibold text-warn">
          Once your answer reaches the agent, there is no way back.
        </p>
      )}
      <Open {...props} />
    </>
  );
}

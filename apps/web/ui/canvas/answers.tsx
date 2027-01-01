import { useState } from 'react';
import { Button } from '../button';
import { AnswerForm, inputStyle, type FormProps } from './answer-form';
import { laterTimes } from './model';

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

/** The form with the two ways to not answer yet. */
function Open(props: FormProps) {
  const [panel, setPanel] = useState<'later' | 'ask'>();
  const toggle = (next: 'later' | 'ask') => () =>
    setPanel((open) => (open === next ? undefined : next));
  return (
    <>
      <AnswerForm {...props} />
      <div className="flex gap-2">
        <Button className="flex-1" aria-expanded={panel === 'later'} onClick={toggle('later')}>
          Later
        </Button>
        <Button className="flex-1" aria-expanded={panel === 'ask'} onClick={toggle('ask')}>
          Ask back
        </Button>
      </div>
      {panel === 'later' && <Later {...props} />}
      {panel === 'ask' && <AskBack {...props} />}
    </>
  );
}

/** An answer that the sender still has to carry out. An approval is never changed, only cancelled. */
function Answered(props: FormProps) {
  const { decision, send, busy } = props;
  const [changing, setChanging] = useState(false);
  if (decision.content.form !== 'approval')
    return changing ? (
      <AnswerForm {...props} />
    ) : (
      <Button className="self-start" onClick={() => setChanging(true)}>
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
export function Controls(props: FormProps) {
  const { state, content, answer } = props.decision;
  if (state === 'submitted' || state === 'answered') return <Answered {...props} />;
  // Work that is done may still get another answer. An approval is over.
  if (state === 'done' && answer && content.form !== 'approval') return <Answered {...props} />;
  if (state !== 'open' && state !== 'clarifying') return null;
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

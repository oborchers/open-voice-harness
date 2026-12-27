import { ArrowUp } from 'lucide-react';
import { useState } from 'react';
import type { UserRequestAnswer } from '@ovh/core/contracts';
import { written } from '../state/approvals';
import type { ApprovalChoice, ApprovalView } from '../state/approvals';
import { ApprovalForm } from './approval-form';
import { Button, IconButton } from './button';

export type Answer = (answer: UserRequestAnswer) => Promise<void>;

function payload(id: string, choice: ApprovalChoice): UserRequestAnswer {
  const requestId = id as UserRequestAnswer['requestId'];
  if (!choice.optionId) return { requestId, outcome: 'declined' };
  return {
    requestId,
    outcome: 'answered',
    optionId: choice.optionId,
    ...(choice.scope ? { scope: choice.scope } : {}),
  };
}

function Choices({ approval, answer }: { approval: ApprovalView; answer: Answer }) {
  const [state, setState] = useState<'ready' | 'sending' | 'failed'>('ready');
  const choose = (choice: ApprovalChoice) => {
    setState('sending');
    void answer(payload(approval.id, choice)).catch(() => setState('failed'));
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {approval.choices.map((choice, index) => (
          <Button
            key={choice.label}
            size="sm"
            variant={index === 0 ? 'primary' : choice.optionId ? 'outline' : 'ghost'}
            className={`h-auto min-h-11 max-w-full py-1.5 whitespace-normal wrap-anywhere ${index === 0 ? 'w-full sm:w-auto' : 'flex-1 sm:flex-none'}`}
            disabled={state === 'sending'}
            onClick={() => choose(choice)}
          >
            {choice.label}
          </Button>
        ))}
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          The answer was not accepted. Reload and check the request.
        </p>
      )}
    </>
  );
}

/** A written answer survives closing the task list until it is sent. */
const drafts = new Map<string, string>();

function Reply({ approval, answer }: { approval: ApprovalView; answer: Answer }) {
  const [text, write] = useState(() => drafts.get(approval.id) ?? '');
  const setText = (value: string) => {
    if (value) drafts.set(approval.id, value);
    else drafts.delete(approval.id);
    write(value);
  };
  const [state, setState] = useState<'ready' | 'sending' | 'failed'>('ready');
  const submit = () => {
    const value = text.trim();
    if (!value || state === 'sending') return;
    setState('sending');
    void answer(written(approval, value))
      .then(() => drafts.delete(approval.id))
      .catch(() => setState('failed'));
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2">
        <textarea
          rows={2}
          aria-label="Your answer"
          placeholder="Your answer"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            submit();
          }}
          className="min-w-0 flex-1 resize-none rounded-lg border border-line bg-bg px-3 py-2 text-base text-ink placeholder:text-muted"
        />
        <IconButton
          label="Send answer"
          type="submit"
          variant="primary"
          disabled={!text.trim() || state === 'sending'}
        >
          <ArrowUp className="size-5" />
        </IconButton>
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          The answer was not accepted. Reload and check the request.
        </p>
      )}
    </form>
  );
}

export function ApprovalCard({ approval, answer }: { approval: ApprovalView; answer?: Answer }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-raise p-3">
      <p className="text-sm break-words">{approval.question}</p>
      {approval.detail && (
        <pre className="max-h-40 overflow-auto rounded-lg bg-soft p-2 font-mono text-xs break-all whitespace-pre-wrap">
          {approval.detail}
        </pre>
      )}
      {answer && approval.choices.length > 0 ? (
        <>
          <Choices approval={approval} answer={answer} />
          {approval.grant && (
            <p className="text-xs break-all text-muted">
              This task and this session also allow: <code>{approval.grant}</code>
            </p>
          )}
        </>
      ) : answer && approval.form ? (
        <ApprovalForm id={approval.id} form={approval.form} answer={answer} />
      ) : answer && approval.reply ? (
        <Reply approval={approval} answer={answer} />
      ) : (
        <p className="text-sm font-medium text-warn">Answer by voice</p>
      )}
    </div>
  );
}

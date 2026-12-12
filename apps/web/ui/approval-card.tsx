import { useState } from 'react';
import type { UserRequestAnswer } from '@ovh/core/contracts';
import type { ApprovalChoice, ApprovalView } from '../state/approvals';
import { Button } from './button';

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
            className={index === 0 ? 'w-full sm:w-auto' : 'flex-1 sm:flex-none'}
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
      ) : (
        <p className="text-sm font-medium text-warn">Answer by voice</p>
      )}
    </div>
  );
}

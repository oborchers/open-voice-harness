import { useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';

export function AnswerHeader({
  env,
  name,
  time,
  speaking,
  answerText,
}: {
  env: BrowserEnv;
  name: string;
  time: string;
  speaking: boolean;
  answerText: string | undefined;
}) {
  const [copy, setCopy] = useState<{ status: 'copied'; text: string } | { status: 'blocked' }>();
  return (
    <>
      <div className="flex min-h-6 flex-wrap items-center gap-x-1 text-xs text-muted">
        <span className="[overflow-wrap:anywhere]">{name}</span> {time}
        {speaking && (
          <span className="flex items-center gap-1 pl-1">
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-accent motion-safe:animate-pulse"
            />
            Speaking
          </span>
        )}
        {answerText && (
          <Button
            variant="ghost"
            className="text-xs"
            aria-label="Copy answer"
            onClick={() =>
              void env.copy(answerText).then(
                () => setCopy({ status: 'copied', text: answerText }),
                () => setCopy({ status: 'blocked' }),
              )
            }
          >
            Copy
          </Button>
        )}
        {answerText && (
          <span role="status">
            {copy?.status === 'copied' &&
              (copy.text === answerText ? 'Copied' : 'Copied earlier text')}
          </span>
        )}
      </div>
      {answerText && copy?.status === 'blocked' && (
        <div className="mb-2 w-full min-w-0 space-y-1">
          <p role="alert" className="text-sm text-bad">
            Copying was blocked. Select the answer below to copy it manually.
          </p>
          <textarea
            aria-label="Answer text for manual copy"
            readOnly
            value={answerText}
            rows={4}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-lg border border-line bg-raise p-2 text-base"
          />
        </div>
      )}
    </>
  );
}

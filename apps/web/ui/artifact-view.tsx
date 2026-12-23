import { Check, Copy, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { IconButton } from './button';
import { Markdown } from './markdown';

function CopyText({ env, text }: { env: BrowserEnv; text: string }) {
  const [state, setState] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (state) return env.later(() => setState(undefined), 2000);
    return undefined;
  }, [env, state]);
  return (
    <>
      <span role="status" className="sr-only">
        {state === 'copied' ? 'Copied' : ''}
        {state === 'failed' ? 'Couldn’t copy' : ''}
      </span>
      <IconButton
        label="Copy text"
        onClick={() =>
          void env.copy(text).then(
            () => setState('copied'),
            () => setState('failed'),
          )
        }
      >
        {state === 'copied' ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Copy className="size-4" aria-hidden="true" />
        )}
      </IconButton>
    </>
  );
}

/**
 * One text to read while the call goes on. It takes no focus when it appears, because the
 * model opens it while the user may be typing.
 */
export function ArtifactView({
  env,
  artifact,
  close,
  failed,
}: {
  env: BrowserEnv;
  artifact: Artifact;
  close: () => void;
  failed: boolean;
}) {
  const heading = useId();
  const { title, text } = artifact.data;
  return (
    <section
      aria-labelledby={heading}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line pr-2 pl-4">
        <h2 id={heading} className="min-w-0 flex-1 truncate text-base font-semibold">
          {title}
        </h2>
        <CopyText env={env} text={text} />
        <IconButton label="Close text" onClick={close}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      {failed && (
        <p role="alert" className="px-4 py-1 text-sm text-warn">
          Couldn’t close the text. Try again.
        </p>
      )}
      {/* A long text scrolls by keyboard as well. */}
      <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        <Markdown text={text} className="mx-auto max-w-3xl break-words" />
      </div>
    </section>
  );
}

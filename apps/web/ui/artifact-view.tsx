import { Check, Copy, FileText, Undo2, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { IconButton } from './button';
import { Markdown } from './markdown';
import { TextPager } from './text-pager';
import type { ConversationTexts } from './use-conversation-texts';
import { useFreshChange } from './use-fresh-change';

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

/** Named only for a text that another sender wrote. */
function Author({ changedBy, revision, updatedAt }: Artifact['data']) {
  if (changedBy.kind !== 'client') return null;
  const time = new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <p className="mt-1 flex text-xs text-muted">
      {/* A long name is shortened, the time stays whole. */}
      <span className="truncate">
        {revision === 1 ? 'From' : 'Changed by'} {changedBy.name}
      </span>
      <span className="shrink-0 whitespace-pre"> · {time}</span>
    </p>
  );
}

const failures = {
  open: 'Couldn’t open the text. Try again.',
  close: 'Couldn’t close the text. Try again.',
  undo: 'Couldn’t undo the change. Try again.',
};

/**
 * One text to read while the call goes on. It takes no focus when it appears, because the
 * model opens it while the user may be typing.
 */
export function ArtifactView({
  env,
  artifact,
  control,
  texts,
  sheet = false,
}: {
  env: BrowserEnv;
  artifact: Artifact;
  texts: ConversationTexts;
  /** On a phone the text lies over the history as a sheet with an edge of its own. */
  sheet?: boolean;
  control: {
    failed: 'open' | 'close' | 'undo' | undefined;
    show: (id: string) => void;
    close: (id: string) => void;
    undo: (artifact: Artifact) => void;
  };
}) {
  const heading = useId();
  const { title, text, previous } = artifact.data;
  const { marks, area } = useFreshChange(env, artifact);
  const close = () => control.close(artifact.id);
  return (
    <section
      aria-labelledby={heading}
      className={`flex min-h-0 min-w-0 flex-1 flex-col bg-side ${sheet ? 'overflow-hidden rounded-2xl border border-line' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line bg-soft py-2 pr-2 pl-4">
        <FileText className="mr-2 size-5 shrink-0 text-accent" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2
            id={heading}
            className="line-clamp-2 text-base leading-tight font-semibold wrap-anywhere"
          >
            {title}
          </h2>
          <Author {...artifact.data} />
        </div>
        <span role="status" className="sr-only">
          {marks ? 'Text updated' : ''}
        </span>
        <IconButton
          label="Undo last change"
          disabled={previous === undefined}
          onClick={() => control.undo(artifact)}
        >
          <Undo2 className="size-4" aria-hidden="true" />
        </IconButton>
        <CopyText key={artifact.id} env={env} text={text} />
        <IconButton label="Close text" onClick={close}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      {control.failed && (
        <p role="alert" className="px-4 py-1 text-sm text-warn">
          {failures[control.failed]}
        </p>
      )}
      {/* A long text scrolls by keyboard as well. */}
      <div
        key={artifact.id}
        ref={area}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
      >
        <Markdown
          text={text}
          changed={marks}
          conversation={artifact.sessionId.replace(/^ses_/, 'conv_')}
          className="mx-auto max-w-3xl break-words"
        />
      </div>
      <TextPager texts={texts.list} shown={artifact.id} show={control.show} />
    </section>
  );
}

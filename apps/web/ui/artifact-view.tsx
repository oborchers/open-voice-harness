import { Check, Copy, FileText, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { ComponentProps } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { IconButton } from './button';
import { ConfirmDialog } from './delete-dialog';
import { DownloadButton, FileBody } from './file-sheet';
import type { Ports } from './hooks';
import { Markdown } from './markdown';
import { PagedBody } from './text-pager';
import { Topic } from './topic';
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
  delete: 'Couldn’t delete the text. Try again.',
};

/** The question before a text or file is deleted. It names what it was asked about. */
function useDeleteQuestion({ id, data }: Artifact, remove: (id: string) => void) {
  const [asked, setAsked] = useState<{ id: string; title: string; file: boolean }>();
  const question = asked && {
    title: asked.file ? 'Delete file?' : 'Delete text?',
    explanation: (
      <p>
        “{asked.title}” is removed permanently
        {asked.file
          ? ', also from the messages it came with.'
          : '. Its images stay in the conversation.'}
      </p>
    ),
    confirm: () => {
      setAsked(undefined);
      remove(asked.id);
    },
  };
  return {
    ask: () => setAsked({ id, title: data.title, file: !!data.file }),
    dialog: <ConfirmDialog question={question} close={() => setAsked(undefined)} />,
  };
}

/** Title, author and the keys of one shown text or file. */
function Head({
  id,
  env,
  artifact,
  marked,
  topic,
  undo,
  remove,
  close,
}: {
  topic: string | undefined;
  id: string;
  env: BrowserEnv;
  artifact: Artifact;
  marked: boolean;
  undo: () => void;
  remove: () => void;
  close: () => void;
}) {
  const { title, text, previous, file } = artifact.data;
  const noun = file ? 'file' : 'text';
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line bg-soft py-2 pr-1 pl-4">
      <FileText className="mr-1 size-5 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {topic && <Topic topic={topic} />}
        <h2 id={id} className="line-clamp-2 text-base leading-tight font-semibold wrap-anywhere">
          {title}
        </h2>
        <Author {...artifact.data} />
      </div>
      <span role="status" className="sr-only">
        {marked ? 'Text updated' : ''}
      </span>
      {file ? (
        // A file is never edited, so it has no key for undo or copy.
        <DownloadButton artifact={artifact} />
      ) : (
        <>
          <IconButton label="Undo last change" disabled={previous === undefined} onClick={undo}>
            <Undo2 className="size-4" aria-hidden="true" />
          </IconButton>
          <CopyText key={artifact.id} env={env} text={text} />
        </>
      )}
      <IconButton label={`Delete ${noun}`} onClick={remove}>
        <Trash2 className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton label={`Close ${noun}`} onClick={close}>
        <X className="size-4" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/** The wording of a text. A long one scrolls by keyboard as well. */
function TextBody({
  artifact,
  area,
  marks,
}: {
  artifact: Artifact;
  area: ReturnType<typeof useFreshChange>['area'];
  marks: ReturnType<typeof useFreshChange>['marks'];
}) {
  return (
    <div
      ref={area}
      tabIndex={0}
      className="sheet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
    >
      <Markdown
        text={artifact.data.text}
        changed={marks}
        conversation={artifact.sessionId.replace(/^ses_/, 'conv_')}
        className="mx-auto max-w-3xl break-words"
      />
    </div>
  );
}

/** A file as it looks, or the wording of a text. */
function Body({
  api,
  env,
  artifact,
  control,
  area,
  marks,
}: ComponentProps<typeof TextBody> & {
  api: Ports['api'];
  env: BrowserEnv;
  control: ComponentProps<typeof ArtifactView>['control'];
}) {
  if (!artifact.data.file)
    return <TextBody key={artifact.id} artifact={artifact} area={area} marks={marks} />;
  return (
    <FileBody
      key={artifact.id}
      api={api}
      env={env}
      inCall={control.inCall}
      artifact={artifact}
      held={control.held === artifact.id}
      start={control.start}
      shown={() => control.markRendered(artifact.id)}
    />
  );
}

/**
 * One text to read while the call goes on. It takes no focus when it appears, because the
 * model opens it while the user may be typing.
 */
export function ArtifactView({
  ports,
  artifact,
  control,
  texts,
  sheet = false,
}: {
  ports: Pick<Ports, 'api' | 'env'>;
  artifact: Artifact;
  texts: ConversationTexts;
  /** On a phone the text lies over the history as a sheet with an edge of its own. */
  sheet?: boolean;
  control: {
    failed: 'open' | 'close' | 'undo' | 'delete' | undefined;
    show: (id: string) => void;
    close: (id: string) => void;
    undo: (artifact: Artifact) => void;
    remove: (id: string) => void;
    markRendered: (id: string) => void;
    /** The HTML file whose page waits for a tap on this screen. */
    held: string | undefined;
    start: () => void;
    /** A call runs in this browser, also while it connects again. */
    inCall: boolean;
  };
}) {
  const heading = useId();
  const { env } = ports;
  const { file } = artifact.data;
  const { marks, area } = useFreshChange(env, artifact);
  const close = () => control.close(artifact.id);
  const deletion = useDeleteQuestion(artifact, control.remove);
  const view = (
    <section
      aria-labelledby={heading}
      className={`flex min-h-0 min-w-0 flex-1 flex-col bg-side ${sheet ? 'overflow-hidden rounded-2xl border border-line' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <Head
        id={heading}
        env={env}
        artifact={artifact}
        marked={!!marks}
        // The list also knows the topic of a file that a task returned.
        topic={texts.list?.find(({ id }) => id === artifact.id)?.topic ?? artifact.data.topic}
        undo={() => control.undo(artifact)}
        remove={deletion.ask}
        close={close}
      />
      {control.failed && (
        <p role="alert" className="px-4 py-1 text-sm text-warn">
          {file
            ? failures[control.failed].replace('the text', 'the file')
            : failures[control.failed]}
        </p>
      )}
      <PagedBody
        env={env}
        texts={texts.list}
        shown={artifact.id}
        show={control.show}
        page={file?.mediaType === 'text/html'}
      >
        <Body
          api={ports.api}
          env={env}
          artifact={artifact}
          control={control}
          area={area}
          marks={marks}
        />
      </PagedBody>
    </section>
  );
  // Outside the section, so Escape in the question does not close the text as well.
  return (
    <>
      {view}
      {deletion.dialog}
    </>
  );
}

import { useId, useMemo, useState } from 'react';
import type { ComponentProps } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { ArtifactHead } from './artifact-head';
import { Button } from './button';
import { ConfirmDialog } from './delete-dialog';
import { FileBody } from './file-sheet';
import type { Ports } from './hooks';
import { diagramStart, Markdown } from './markdown';
import { StepsContext } from './steps-context';
import { PagedBody } from './text-pager';
import type { ConversationTexts } from './use-conversation-texts';
import { useFreshChange } from './use-fresh-change';

const failures = {
  open: 'Couldn’t open the text. Try again.',
  close: 'Couldn’t close the text. Try again.',
  undo: 'Couldn’t undo the change. Try again.',
  delete: 'Couldn’t delete the text. Try again.',
  step: 'Couldn’t change the step. Try again.',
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

/** The wording of a text. A long one scrolls by keyboard as well. */
function TextBody({
  env,
  artifact,
  change,
  steps,
}: {
  env: BrowserEnv;
  artifact: Artifact;
  change: ReturnType<typeof useFreshChange>;
  steps: { step: number; go: (id: string, step: number) => void };
}) {
  const { text, place } = artifact.data;
  const offset = useMemo(() => diagramStart(text), [text]);
  const diagram = {
    env,
    offset,
    step: steps.step,
    asked: place?.time,
    go: (step: number) => steps.go(artifact.id, step),
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={change.area}
        {...change.handlers}
        tabIndex={0}
        data-glow={change.glowing || undefined}
        className="sheet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
      >
        <StepsContext value={diagram}>
          <Markdown
            text={text}
            changed={change.marks}
            conversation={artifact.sessionId.replace(/^ses_/, 'conv_')}
            className="mx-auto max-w-3xl break-words"
          />
        </StepsContext>
      </div>
      {change.away && (
        <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
          <Button className="pointer-events-auto shadow-lg" onClick={change.show}>
            Show change
          </Button>
        </div>
      )}
    </div>
  );
}

/** A file as it looks, or the wording of a text. */
function Body({
  api,
  env,
  artifact,
  control,
  change,
}: Pick<ComponentProps<typeof TextBody>, 'artifact' | 'change'> & {
  api: Ports['api'];
  env: BrowserEnv;
  control: ComponentProps<typeof ArtifactView>['control'];
}) {
  if (!artifact.data.file)
    return (
      <TextBody
        key={artifact.id}
        env={env}
        artifact={artifact}
        change={change}
        steps={control.steps}
      />
    );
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
  /** On a phone the text covers the conversation, under a head of one low row. */
  sheet?: boolean;
  control: {
    failed: 'open' | 'close' | 'undo' | 'delete' | 'step' | undefined;
    /** The step of the diagram on screen. */
    steps: { step: number; go: (id: string, step: number) => void };
    show: (id: string) => void;
    close: (id: string) => void;
    undo: (artifact: Artifact) => void;
    remove: (id: string) => void;
    markRendered: (id: string) => void;
    /** The newest version whose change was in sight here. */
    seen: (id: string, revision: number) => void;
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
  const change = useFreshChange(env, artifact, control.seen);
  const close = () => control.close(artifact.id);
  const deletion = useDeleteQuestion(artifact, control.remove);
  const view = (
    <section
      aria-labelledby={heading}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-side"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <ArtifactHead
        phone={sheet}
        id={heading}
        artifact={artifact}
        marked={!!change.marks && !change.asked}
        // The list also knows the topic of a file that a task returned.
        topic={texts.list?.find(({ id }) => id === artifact.id)?.topic ?? artifact.data.topic}
        undo={() => {
          change.follow();
          control.undo(artifact);
        }}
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
        <Body api={ports.api} env={env} artifact={artifact} control={control} change={change} />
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

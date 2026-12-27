import {
  Captions,
  CaptionsOff,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  RotateCcw,
  X,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useContext, useState, type ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { parseSteps, type Step, type Steps } from '@ovh/core/contracts';
import { IconButton } from './button';
import { CodeBlock, source } from './code-block';
import { usePreference } from './hooks';
import { useLayer } from './layers';
import { StepsContext } from './steps-context';
import { stepState } from './steps-layout';
import { StepsPicture } from './steps-picture';

interface Shown {
  diagram: Steps;
  at: number;
  go: (step: number) => void;
  text: boolean;
  setText: (text: boolean) => void;
  play: string;
  follow: string;
  replay: () => void;
}

/** One row above the picture. The pill to the next text floats at the bottom. */
function Controls({ shown, last }: { shown: Shown; last: ComponentProps<'div'>['children'] }) {
  const { diagram, at, go, text, setText, replay } = shown;
  const count = diagram.steps.length;
  return (
    <div data-controls className="steps-controls">
      <IconButton label="Previous step" aria-disabled={at === 0} onClick={() => at && go(at)}>
        <ChevronLeft className="size-5" aria-hidden="true" />
      </IconButton>
      <span className="min-w-9 text-center text-sm text-muted tabular-nums">
        {at + 1}/{count}
      </span>
      <IconButton
        label="Next step"
        variant="primary"
        aria-disabled={at === count - 1}
        onClick={() => at < count - 1 && go(at + 2)}
      >
        <ChevronRight className="size-5" aria-hidden="true" />
      </IconButton>
      <span className="flex-1" />
      <IconButton label="Replay step" onClick={replay}>
        <RotateCcw className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton label={text ? 'Hide text' : 'Show text'} onClick={() => setText(!text)}>
        {text ? (
          <CaptionsOff className="size-4" aria-hidden="true" />
        ) : (
          <Captions className="size-4" aria-hidden="true" />
        )}
      </IconButton>
      {last}
    </div>
  );
}

/**
 * The step in words. Each arrow reads as "from to to: name". What only the picture shows, the
 * lit and the dropped nodes, is there for a screen reader.
 */
function Words({ diagram, step, at }: { diagram: Steps; step: Step; at: number }) {
  const names = new Map(diagram.nodes.map(({ id, name }) => [id, name]));
  const named = (ids: Iterable<string>) => [...ids].map((id) => names.get(id)).join(', ');
  const { off } = stepState(diagram, at);
  return (
    <div className="steps-words">
      <p className="steps-title">{step.title}</p>
      {step.text && <p>{step.text}</p>}
      {step.focus.length > 0 && <p className="sr-only">In focus: {named(step.focus)}</p>}
      {off.size > 0 && <p className="sr-only">Left out: {named(off)}</p>}
      {step.flows.length > 0 && (
        <ol className="steps-flows">
          {step.flows.map(({ key, from, to, label }) => (
            <li key={key}>
              {names.get(from)}
              <span aria-hidden="true"> → </span>
              <span className="sr-only"> to </span>
              {names.get(to)}
              {label && <span className="text-muted">: {label}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The picture and, unless it is put away, the words under it. */
function Stage({ shown, roomy }: { shown: Shown; roomy?: boolean }) {
  const { diagram, at, text, play } = shown;
  const step = diagram.steps[at]!;
  const named = step.flows.filter(({ label }) => label);
  return (
    <>
      <p role="status" className="sr-only">
        {`Step ${at + 1} of ${diagram.steps.length}: ${step.title}`}
      </p>
      <StepsPicture
        diagram={diagram}
        at={at}
        play={play}
        follow={shown.follow}
        names={!text}
        roomy={roomy ?? false}
      />
      {text ? (
        <Words diagram={diagram} step={step} at={at} />
      ) : (
        <>
          {named.length > 0 && (
            <p aria-hidden="true" className="steps-legend">
              {step.flows
                .flatMap(({ label }, index) =>
                  label ? [`${step.flows.length > 1 ? `${index + 1} ` : ''}${label}`] : [],
                )
                .join(' · ')}
            </p>
          )}
          <div className="sr-only">
            <Words diagram={diagram} step={step} at={at} />
          </div>
        </>
      )}
    </>
  );
}

/** The diagram over the whole screen, where it has more room. The keys stay. */
function Enlarged({ shown }: { shown: Shown }) {
  const [open, setOpen] = useState(false);
  useLayer(() => setOpen(false), open);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <IconButton label="Enlarge diagram">
          <Maximize2 className="size-4" aria-hidden="true" />
        </IconButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          // A focused key would open its tooltip over the picture.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.target as HTMLElement).focus();
          }}
          // An open tooltip of a key takes Escape for itself, so the view closes on its own.
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setOpen(false);
          }}
          className="fixed inset-0 z-50 flex flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-ink"
        >
          <Dialog.Title className="sr-only">Diagram</Dialog.Title>
          <div className="min-h-0 flex-1 overflow-y-auto px-4">
            <div className="steps is-enlarged mx-auto max-w-4xl pb-4">
              <Controls
                shown={shown}
                last={
                  <Dialog.Close asChild>
                    <IconButton label="Close">
                      <X className="size-4" aria-hidden="true" />
                    </IconButton>
                  </Dialog.Close>
                }
              />
              <Stage shown={shown} roomy />
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A diagram that the user walks through step by step. */
function StepsView({ diagram, changed }: { diagram: Steps; changed: boolean }) {
  const { env, step, asked, go } = useContext(StepsContext)!;
  const [text, setText] = usePreference({ env }, 'ovh.stepsText', true);
  const [replays, setReplays] = useState(0);
  const [taps, setTaps] = useState(0);
  const at = Math.min(step, diagram.steps.length) - 1;
  const shown: Shown = {
    diagram,
    at,
    go: (next) => {
      setTaps((count) => count + 1);
      go(next);
    },
    text,
    setText,
    play: `${at}:${replays}:${asked ?? ''}`,
    follow: `${taps}:${asked ?? ''}`,
    replay: () => setReplays((count) => count + 1),
  };
  return (
    <div className="steps" data-changed={changed ? '' : undefined}>
      <Controls shown={shown} last={<Enlarged shown={shown} />} />
      <Stage shown={shown} />
    </div>
  );
}

/** A code block, or in a shown text its one diagram. */
export function DiagramOrCode(props: ComponentProps<'pre'> & ExtraProps) {
  const context = useContext(StepsContext);
  const { node } = props;
  if (context && context.offset !== undefined && node?.position?.start.offset === context.offset) {
    const read = parseSteps(source(node).text);
    const code = node.children.find((child) => child.type === 'element');
    if (!('problem' in read))
      return <StepsView diagram={read} changed={code?.properties['dataChanged'] !== undefined} />;
  }
  return <CodeBlock {...props} />;
}

/** The state of writing on the workbench, and what starts and ends it. */
import { useState } from 'react';
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Artifact } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import { divider, sideBySide, subjectOf, type Desk, type Feedback } from './desk';
import { artifactQuery } from './refs';
import { useBench, type Bench, type BenchWindow } from './use-bench';
import { withSection } from './writing-text';

type Places = ReturnType<typeof useBench>;

/** The texts among the windows, read as the windows read them. */
function useTexts(ports: Ports, windows: BenchWindow[]): ReadonlyMap<string, Artifact> {
  const refs = windows
    .filter(({ part, ref }) => !part && ref.startsWith('art_'))
    .map(({ ref }) => ref);
  const queries = useQueries({ queries: refs.map((ref) => artifactQuery(ports, ref)) });
  const texts = new Map<string, Artifact>();
  queries.forEach(({ data }, at) => {
    if (data && !data.data.file) texts.set(refs[at]!, data);
  });
  return texts;
}

/** The chosen text, else of the shown ones that whose words changed last. */
function writingOf(texts: ReadonlyMap<string, Artifact>, chosen: string | undefined) {
  if (chosen && texts.has(chosen)) return chosen;
  const shown = [...texts.values()].filter(({ state }) => state === 'open');
  return shown.sort((a, b) => b.data.updatedAt.localeCompare(a.data.updatedAt))[0]?.id;
}

interface Acting {
  ports: Ports;
  client: QueryClient;
  places: Places;
  /** Brings the workbench into view. */
  show: () => void;
}

const keep = ({ ports, client }: Acting, artifact: Artifact) =>
  client.setQueryData(artifactQuery(ports, artifact.id).queryKey, artifact);

/** A new text of the user. The server lays it on the workbench, into a gap. */
async function start(acting: Acting, input: Parameters<Ports['api']['newArtifact']>[0]) {
  const made = await acting.ports.api.newArtifact(input);
  keep(acting, made);
  await acting.client.invalidateQueries({ queryKey: ['canvas-places'] });
  return made.id;
}

/** Lays what is not there yet, one after the other. */
async function layAll({ places }: Acting, refs: string[]) {
  for (const ref of refs)
    if (!places.windows.some((window) => window.ref === ref)) await places.lay(ref);
}

const title = (name: string) => Array.from(`Feedback on ${name}`).slice(0, 160).join('');

async function startFeedback(
  acting: Acting,
  ref: string,
  name: string,
  topic: string | undefined,
): Promise<Feedback> {
  const before = acting.places.question;
  await layAll(acting, [ref]);
  const input = { title: title(name), text: '1. ', about: [ref], ...(topic && { topic }) };
  const text = await start(acting, input);
  return { text, about: [ref], split: divider.start, before: before === ref ? undefined : before };
}

/** Names one more thing in the text and gives it a heading of its own. */
async function add(acting: Acting, text: Artifact, names: [string, string], ref: string) {
  const { api } = acting.ports;
  keep(acting, await api.artifact(text.id, { action: 'about', about: [ref] }));
  const base = text.data.text;
  const next = withSection(base, ...names);
  keep(acting, await api.artifact(text.id, { action: 'write', base, text: next }));
}

const named = ({ item, title }: BenchWindow) => `${item} · ${title}`;

/** Runs one step and says so when it does not work. */
function useAttempt() {
  const [failed, setFailed] = useState<string>();
  const attempt = (what: string, work: () => Promise<void>) => {
    setFailed(undefined);
    void work().catch(() => setFailed(what));
  };
  return { failed, attempt };
}

function useChoice() {
  const [chosen, setChosen] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const [feedback, setFeedback] = useState<Feedback>();
  const take = (ref: string) => {
    setChosen(ref);
    setFocus(ref);
  };
  return { chosen, focus, setFocus, feedback, setFeedback, take };
}

interface Step {
  acting: Acting;
  choice: ReturnType<typeof useChoice>;
  texts: ReadonlyMap<string, Artifact>;
  attempt: ReturnType<typeof useAttempt>['attempt'];
}

/** Starting texts, and choosing which one is written. */
function writingSteps({ acting, choice, texts, attempt }: Step) {
  const { ports, show } = acting;
  const { take } = choice;
  return {
    /** The conversation shows the text that is written, so that the call talks about the same. */
    write(ref: string) {
      take(ref);
      attempt('Couldn’t open the text.', async () => {
        keep(acting, await ports.api.artifact(ref, { action: 'open' }));
      });
    },
    newText: () =>
      attempt('Couldn’t start the text.', async () => {
        take(await start(acting, { title: 'New text', text: '' }));
        show();
      }),
    undoText(ref: string) {
      const revision = texts.get(ref)?.data.revision;
      if (revision === undefined) return;
      attempt('Couldn’t undo the change.', async () => {
        keep(acting, await ports.api.artifact(ref, { action: 'undo', revision }));
      });
    },
  };
}

/** Feedback beside what it is about, and the way back from it. */
function feedbackSteps({ acting, choice, texts, attempt }: Step) {
  const { places, show } = acting;
  const { feedback, setFeedback, take } = choice;
  const enter = (next: Feedback) => {
    setFeedback(next);
    take(next.text);
    show();
  };
  return {
    giveFeedback: (ref: string, name: string, topic?: string) =>
      attempt('Couldn’t start the feedback.', async () =>
        enter(await startFeedback(acting, ref, name, topic)),
      ),
    addToFeedback(window: BenchWindow) {
      const text = feedback && texts.get(feedback.text);
      const first = places.windows.find(({ ref }) => ref === feedback?.about[0]);
      if (!feedback || !text || !first) return;
      const ref = subjectOf(window, places.question);
      attempt('Couldn’t add it to the feedback.', async () => {
        await add(acting, text, [named(first), named(window)], ref);
        setFeedback({ ...feedback, about: [...feedback.about, ref] });
      });
    },
    showAbout(ref: string) {
      const about = texts.get(ref)?.data.about?.map((subject) => subject.ref);
      if (!about) return;
      attempt('Couldn’t show what it is about.', async () => {
        const before = places.question;
        await layAll(acting, about);
        enter({ text: ref, about, split: divider.start, before });
      });
    },
    divide(at: number) {
      const split = Math.round(Math.min(divider.most, Math.max(divider.least, at)));
      if (feedback) setFeedback({ ...feedback, split });
    },
    done() {
      setFeedback(undefined);
      const before = feedback?.before;
      if (before && before !== places.question) void places.lay(before);
    },
  };
}

/** The workbench with the writing on it. */
export function useDeskBench(ports: Ports, enabled: boolean, show: () => void): Bench {
  const places = useBench(ports, enabled);
  const client = useQueryClient();
  const texts = useTexts(ports, places.windows);
  const choice = useChoice();
  const { failed, attempt } = useAttempt();
  const { chosen, focus, setFocus, feedback } = choice;
  const step = { acting: { ports, client, places, show }, choice, texts, attempt };
  const desk: Desk = {
    texts,
    writing: writingOf(texts, chosen),
    focus,
    focused: () => setFocus(undefined),
    feedback,
    failed,
    ...writingSteps(step),
    ...feedbackSteps(step),
  };
  const windows = feedback ? sideBySide(places.windows, feedback) : places.windows;
  return { ...places, windows, desk };
}

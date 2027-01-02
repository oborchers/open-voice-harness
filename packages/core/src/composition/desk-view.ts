import type { Decision, Document } from '../contracts';

/** What a screen must show or the voice must read before a yes counts. */
const onScreen =
  "This version is open on the user's screen. Name the action, recipients, account and attachments, then take the answer. Do not read the text aloud.";
const readAloud =
  'This version is not open on a screen. Read the whole approval aloud before you take the answer.';

const clip = (text: string | undefined, length: number): string | undefined =>
  text && text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** Fields without a value are left out, so the state stays small. */
function given<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/** What the voice names before it takes a yes, so that the state alone is enough for that. */
function beforeYes({ approval }: Decision['content']) {
  if (!approval) return;
  const { action, account, recipients, attachments } = approval;
  const files = attachments?.map(({ name }) => name);
  return given({ action, account, recipients, attachments: files });
}

/** The line of a decision in the state and in lists. */
export function decisionLineOf({ id, number, content, report, state }: Decision) {
  const { question, area, topic, deadline, recommendation } = content;
  return given({
    number,
    id,
    question: clip(question, 300),
    area,
    topic,
    deadline,
    recommendation: clip(recommendation, 300),
    // Name all of this before you take a yes.
    approval: beforeYes(content),
    // The sender answered what the user asked back.
    replied: state === 'open' && report ? true : undefined,
  });
}

/** Everything that the user can ask about a decision and that an answer needs. */
export function decisionOf(decision: Decision, visible: boolean) {
  const { id, number, state, content, report, answer } = decision;
  const { question, area, topic, deadline, recommendation } = content;
  const { context, details, options, fields, approval, refs } = content;
  return given({
    number,
    id,
    state,
    question,
    area,
    topic,
    deadline,
    recommendation,
    context,
    details,
    options,
    fields,
    refs,
    reply_of_sender: report,
    answer: answer && given({ options: answer.option_ids, text: answer.text, kind: answer.kind }),
    approval,
    how_to_approve: approval ? (visible ? onScreen : readAloud) : undefined,
  });
}

/** An answer to a decision that the call had not shown is said back, so that it can be corrected. */
export function unshownOf({ content, answer }: Decision) {
  const chosen = answer?.option_ids?.map(
    (id) => content.options?.find((option) => option.id === id)?.label ?? id,
  );
  return {
    question: clip(content.question, 300),
    stored_answer: given({
      kind: answer?.kind,
      options: chosen,
      values: answer?.values,
      words: answer?.text,
    }),
    tell_the_caller:
      'They had not seen this one. Say the question and the stored answer in a few words, so that they can correct it.',
  };
}

/** An answer reaches the sender; nothing that it allows has happened yet. */
export function sentOf({ number, id, state }: Decision, kind: 'question' | 'later' | undefined) {
  const means = {
    answer:
      'The answer was passed on to the sender. Nothing is carried out yet: say that it is passed on, not that it is done.',
    question: 'The question was passed on to the sender.',
    later: 'It is put off. No answer was passed on.',
  };
  return { number, id, state, means: means[kind ?? 'answer'] };
}

export function sheetLineOf({ id, number, title, area, topic }: Document) {
  return given({ number, id, title: clip(title, 200), area, topic });
}

const pageLength = 16_000;

export function sheetOf(document: Document, offset: number) {
  const { text } = document;
  const end = Math.min(offset + pageLength, text.length);
  return {
    ...sheetLineOf(document),
    text: text.slice(offset, end),
    total: text.length,
    nextOffset: end < text.length ? end : null,
  };
}

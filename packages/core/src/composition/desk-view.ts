import type { Decision, Document } from '../contracts';

/** What a screen must show or the voice must read before a yes counts. */
const onScreen =
  "This version is open on the user's screen. Name the action, recipients, account and attachments, then take the answer. Do not read the text aloud.";
const readAloud =
  'This version is not open on a screen. Read the whole approval aloud before you take the answer.';

const clip = (text: string | undefined, length: number): string | undefined =>
  text && text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** The number names a decision or sheet to the model; only one without a number goes by its ID. */
const named = ({ id, number }: { id: string; number?: number }) => (number ? { number } : { id });

const cut = (text: string | undefined, length: number): string | undefined =>
  text && text.length > length
    ? `${text.slice(0, length)}… (cut here; status with its number has all of it)`
    : text;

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

/** The line of a decision in a list, with its ID when the number alone does not name it. */
export function decisionLineOf(decision: Decision, shared = false) {
  const { content, report, state } = decision;
  const { question, area, topic, deadline, recommendation } = content;
  return given({
    ...named(decision),
    ...(shared && { id: decision.id }),
    question: clip(question, 300),
    area,
    topic,
    deadline,
    recommendation: clip(recommendation, 300),
    // The sender answered what the user asked back.
    replied: state === 'open' && report ? true : undefined,
  });
}

/** The most urgent decision in the state of a call, with what an answer to it needs. */
export function topOf(decision: Decision) {
  const { content, report } = decision;
  const { options, fields, details, context, refs } = content;
  return given({
    ...decisionLineOf(decision),
    options: options?.map(({ id, label, detail }) => given({ id, label, detail })),
    fields,
    details,
    context: cut(context, 1500),
    // A doc_ among them holds what the question rests on.
    refs,
    reply_of_sender: cut(report, 600),
    // Name all of this before you take a yes.
    approval: beforeYes(content),
  });
}

/** Everything that the user can ask about a decision and that an answer needs. */
export function decisionOf(decision: Decision, visible: boolean) {
  const { state, content, report, answer } = decision;
  const { question, area, topic, deadline, recommendation } = content;
  const { context, details, options, fields, approval, refs } = content;
  return given({
    ...named(decision),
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
      'It was not on screen. Say the question and the stored answer in a few words, so that they can correct it.',
  };
}

/** An answer reaches the sender; nothing that it allows has happened yet. */
export function sentOf(decision: Decision, kind: 'question' | 'later' | undefined) {
  const sender = decision.content.sender ?? 'the sender';
  const say = {
    answer: `Passed on to ${sender}, who reports when it is done.`,
    question: `Asked ${sender}. The reply comes back to this question.`,
    later: 'Put off. Nothing was passed on.',
  };
  return {
    ...named(decision),
    state: decision.state,
    say_in_their_language: say[kind ?? 'answer'],
  };
}

export function sheetLineOf(sheet: Document) {
  const { title, area, topic } = sheet;
  return given({ ...named(sheet), title: clip(title, 200), area, topic });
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

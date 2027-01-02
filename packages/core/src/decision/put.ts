import {
  correction,
  parseId,
  refiled,
  topicKey,
  type DecisionPut,
  type DecisionPutResult,
  type DecisionSimilar,
  type DecisionTopic,
} from '../contracts';
import { Conflict } from '../kernel-errors';
import type { Author, DecisionStorage } from './base';
import { without, type DecisionRow } from './records';
import { asked, checkPut, formOf, stable } from './rules';
import { closest, orderedTopics } from './similar';

const week = 7 * 24 * 60 * 60 * 1000;
const hint =
  'Similar decisions exist and yours is stored beside them. You can change your own question under ' +
  'the same key, put both into one series, close yours as superseded by the other, or leave it.';

/** A series gets its next place unless the sender names one or the decision keeps its own. */
function placed(
  storage: DecisionStorage,
  folder: string,
  content: DecisionPut,
  prior?: DecisionRow,
): DecisionPut {
  const { series } = content;
  if (!series) return content;
  const before = prior?.value.content.series;
  const same = before?.key === series.key && before.edition === series.edition;
  const position =
    series.position ??
    (same ? before.position : undefined) ??
    storage.records.lastPosition(folder, series.key, series.edition) + 1;
  return { ...content, series: { ...series, position } };
}

function wording(storage: DecisionStorage, row: DecisionRow): string | undefined {
  if (row.state !== 'answered' && row.state !== 'done') return;
  const entry =
    row.value.answer === undefined ? undefined : storage.records.entry(row.value.answer);
  // An answer that its sender has not read can still be taken back and is shown to no other.
  if (!entry?.read) return;
  const labels = new Map(row.value.content.options?.map(({ id, label }) => [id, label]));
  const chosen = entry.option_ids?.map((id) => labels.get(id) ?? id) ?? [];
  const filled = Object.entries(entry.values ?? {}).map(([id, value]) => `${id}: ${value}`);
  return [...chosen, ...filled, ...(entry.text ? [entry.text] : [])].join(', ') || undefined;
}

function similar(
  storage: DecisionStorage,
  folder: string,
  content: DecisionPut,
): DecisionSimilar[] {
  const since = new Date(Date.parse(storage.now()) - week).toISOString();
  const candidates = storage.records.recent(folder, since);
  return closest(content.question, candidates, (row) => row.value.content.question).map((row) => {
    const answer = wording(storage, row);
    return {
      id: row.id,
      key: row.value.content.key,
      sender: row.value.content.sender ?? row.value.principal,
      question: row.value.content.question,
      state: row.state,
      ...(answer ? { answer } : {}),
    };
  });
}

/** The topics in use, closest name first, each with the area that it was last used with. */
export function inUse(storage: DecisionStorage, folder: string, name: string): DecisionTopic[] {
  // A topic that was renamed or joined with another is listed under its name now.
  const now = ({ topic, area }: { topic: string; area?: string | null }) => {
    const filed = storage.ports.filed(folder, '', { topic, area: area ?? undefined });
    return { topic: filed.topic ?? topic, area: filed.area };
  };
  const used = storage.records.topics(folder).map(now);
  const others = storage.ports.topics(folder).map(now);
  const areas = new Map<string, string>();
  for (const { topic, area } of [...others, ...used]) if (area) areas.set(topicKey(topic), area);
  const names = [...used, ...others].map(({ topic }) => topic);
  return orderedTopics(name, names).map((topic) => {
    const area = areas.get(topicKey(topic));
    return { topic, ...(area ? { area } : {}) };
  });
}

function create(
  storage: DecisionStorage,
  folder: string,
  content: DecisionPut,
  principal: string,
): DecisionRow {
  const now = storage.now();
  return storage.save({
    id: parseId('dec', storage.ports.ids.next('dec')),
    folder,
    state: 'open',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    value: { content: placed(storage, folder, content), principal },
  });
}

/** Whether an approval was given for content that has changed since, such as a named artifact. */
function outdated(storage: DecisionStorage, prior: DecisionRow, next: DecisionPut): boolean {
  const { answer } = prior.value;
  const approved = answer === undefined ? undefined : storage.records.entry(answer)?.fingerprint;
  return approved !== undefined && approved !== storage.fingerprint(next);
}

/** The same key again. Only a new question opens the decision for a new answer. */
function revise(
  storage: DecisionStorage,
  prior: DecisionRow,
  content: DecisionPut,
  principal: string,
): DecisionRow {
  // Nothing of the other sender's decision goes with the refusal.
  if (prior.value.principal !== principal) throw new Conflict('Another sender uses this key');
  const next = placed(storage, prior.folder, content, prior);
  const renewed =
    prior.state === 'closed' ||
    asked(next) !== asked(prior.value.content) ||
    outdated(storage, prior, next);
  if (!renewed) {
    if (stable(next) === stable(prior.value.content)) return prior;
    return storage.save({ ...prior, value: { ...prior.value, content: next } });
  }
  storage.drop(prior);
  return storage.save({
    ...without(prior, 'snoozedUntil'),
    state: 'open',
    revision: prior.revision + 1,
    value: { content: next, principal },
  });
}

function store(
  storage: DecisionStorage,
  folder: string,
  input: DecisionPut,
  author: Author,
): DecisionPutResult {
  const content = {
    ...without(input, 'request_id'),
    form: formOf(input),
    sender: input.sender ?? author.name,
  };
  if (storage.records.sender(folder, author.principal, content, storage.now()))
    storage.ports.announce(folder, 'senders.changed', []);
  const prior = storage.records.byKey(folder, content.key);
  const topics = inUse(storage, folder, content.topic ?? content.question);
  const near = prior ? [] : similar(storage, folder, content);
  const row = prior
    ? revise(storage, prior, content, author.principal)
    : create(storage, folder, content, author.principal);
  const decision = storage.view(row, true);
  const moved = refiled(content, decision.content) ? correction(decision.content) : undefined;
  const hints = [near.length ? hint : undefined, moved].filter(Boolean).join(' ');
  return {
    decision,
    ...(near.length ? { similar: near } : {}),
    ...(hints ? { hint: hints } : {}),
    topics,
  };
}

/** Asks the user, or changes the question that the same key asked before. */
export function putDecision(
  storage: DecisionStorage,
  folder: string,
  input: DecisionPut,
  author: Author,
): DecisionPutResult {
  checkPut({ ...input, form: formOf(input) });
  const work = () => storage.ports.transaction(() => store(storage, folder, input, author));
  if (!input.request_id) return work();
  const scope = `decision:put:${author.principal}:${folder}`;
  return storage.ports.once(scope, input.request_id, stable(input), work);
}

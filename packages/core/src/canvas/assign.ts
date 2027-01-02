/** The command that files a thing under a topic, or a topic elsewhere. */
import { InputError, normalizeTopic, topicKey, topicsInUse } from '../contracts';
import type { Assignment } from './filing';
import type { Item } from './items';
import type { CanvasPorts } from './ports';
import { one, type Run } from './targets';

/** The topics in use under the names that they have now. */
function known(ports: CanvasPorts, { folder, items, fields }: Run) {
  const shown = items.flatMap(({ ref }) => fields.subject(ref) ?? []);
  return topicsInUse([...ports.topics(folder), ...shown]);
}

type Known = ReturnType<typeof known>;

const spelled = (topics: Known, name: string) =>
  topics.get(topicKey(name))?.topic ?? normalizeTopic(name);

function ofItem(topics: Known, run: Run): { rule: Assignment; target: Item } {
  const { topic, area } = run.command;
  if (topic === undefined) throw new InputError('assign of an item needs topic');
  const target = one(run);
  const key = run.fields.subject(target.ref)?.key;
  if (!key) throw new InputError(`${target.ref} has no topic to change`);
  const to = spelled(topics, topic);
  const of = area === undefined ? topics.get(topicKey(to))?.area : normalizeTopic(area);
  return { target, rule: { thing: key, topic: to, ...(of && { area: of }) } };
}

function ofTopic(topics: Known, from: string, run: Run): { rule: Assignment } {
  const { topic, area } = run.command;
  if (topic === undefined && area === undefined)
    throw new InputError('assign of a topic needs topic or area');
  const source = topics.get(topicKey(from));
  if (!source) throw new InputError(`There is no topic ${from}`);
  // The same name in another spelling renames. Another name may be one that is in use already.
  const renamed = topic !== undefined && topicKey(topic) === topicKey(from);
  const name = topic ?? source.topic;
  const to = renamed || topic === undefined ? normalizeTopic(name) : spelled(topics, name);
  const merged = topicKey(to) !== topicKey(source.topic);
  // Two topics that become one stand in the area of the one that stays.
  const joined = merged ? (topics.get(topicKey(to))?.area ?? source.area) : undefined;
  const of = area === undefined ? joined : normalizeTopic(area);
  if (to === source.topic && of === undefined)
    throw new InputError(`${source.topic} is named like that already`);
  return { rule: { from: source.topic, topic: to, ...(of && { area: of }) } };
}

/** The correction that a command gives, in the names in use now. */
export function assignmentOf(
  ports: CanvasPorts,
  run: Run,
): { rule: Assignment; target?: Item | undefined } {
  const { item, from } = run.command;
  if ((item === undefined) === (from === undefined))
    throw new InputError('assign needs either item or from');
  const topics = known(ports, run);
  return from === undefined ? ofItem(topics, run) : ofTopic(topics, from, run);
}

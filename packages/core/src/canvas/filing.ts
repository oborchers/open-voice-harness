/**
 * Where things were filed by hand, over what their senders say. The `assign` commands of the
 * canvas log are the only store of that: a cleanup of `canvas_commands` must never drop one.
 */
import type { DatabasePort, Filed } from '../contracts';
import { topicKey } from '../contracts';
import { assignments } from './history';
import type { CanvasPorts } from './ports';

/**
 * One correction: a thing goes to a topic, or a topic goes by another name, into another topic or
 * into an area. With the same name as `from`, only the area changes.
 */
export type Assignment =
  { thing: string; topic: string; area?: string } | { from: string; topic: string; area?: string };

interface Owned<T> {
  value: T;
  /** The user's own correction, which no agent changes. */
  user: boolean;
}

const same = (a: string, b: string) => topicKey(a) === topicKey(b);

/** What the standing corrections of one folder add up to. */
export class Filing {
  private readonly things = new Map<string, Owned<{ topic: string; area?: string | undefined }>>();
  /** Where a topic name that was given up leads now, by its key. Never to another such name. */
  private readonly names = new Map<string, Owned<string>>();
  private readonly areas = new Map<string, Owned<string>>();

  /** Takes a correction in. False when one of the user stands in the way of an agent. */
  add(rule: Assignment, user: boolean): boolean {
    return 'thing' in rule ? this.place(rule, user) : this.rename(rule, user);
  }

  /** The topic and area of a thing, from what its sender says. */
  resolve(key: string | undefined, { topic, area }: Filed): Filed {
    const thing = key === undefined ? undefined : this.things.get(key)?.value;
    const named = thing?.topic ?? (topic && (this.names.get(topicKey(topic))?.value ?? topic));
    const of = thing?.area ?? (named ? this.areas.get(topicKey(named))?.value : undefined) ?? area;
    return { ...(named && { topic: named }), ...(of && { area: of }) };
  }

  /** The topics that single things were filed under, each with its area. */
  targets(): { topic: string; area?: string }[] {
    return [...this.things.values()].map(({ value }) => {
      const area = value.area ?? this.areas.get(topicKey(value.topic))?.value;
      return { topic: value.topic, ...(area && { area }) };
    });
  }

  private place(rule: Extract<Assignment, { thing: string }>, user: boolean): boolean {
    if (!user && this.things.get(rule.thing)?.user) return false;
    // The user may take up a name again. An agent that uses an old one means where it leads.
    const topic = user ? rule.topic : (this.names.get(topicKey(rule.topic))?.value ?? rule.topic);
    this.things.set(rule.thing, { value: { topic, area: rule.area }, user });
    return true;
  }

  private rename(
    { from, topic, area }: Extract<Assignment, { from: string }>,
    user: boolean,
  ): boolean {
    const leads = this.names.get(topicKey(topic))?.value;
    // Back to a name that led here: that name lives again.
    const back = leads !== undefined && same(leads, from);
    const to = leads === undefined || back ? topic : leads;
    if (topic === from) return area !== undefined && this.shelve(to, area, user);
    if (!this.move(from, { topic, to, back }, user)) return false;
    if (area !== undefined) this.shelve(to, area, user);
    return true;
  }

  private move(
    from: string,
    { topic, to, back }: { topic: string; to: string; back: boolean },
    user: boolean,
  ): boolean {
    const key = topicKey(from);
    if (!user && (this.names.get(key)?.user || (back && this.names.get(topicKey(topic))?.user)))
      return false;
    this.names.delete(topicKey(to));
    for (const name of this.names.values()) if (same(name.value, from)) name.value = to;
    this.names.set(key, { value: to, user });
    for (const { value } of this.things.values()) if (same(value.topic, from)) value.topic = to;
    if (key !== topicKey(to)) this.areas.delete(key);
    return true;
  }

  private shelve(topic: string, area: string, user: boolean): boolean {
    const key = topicKey(topic);
    if (!user && this.areas.get(key)?.user) return false;
    this.areas.set(key, { value: area, user });
    // The topic was filed last, so it counts for the things in it too.
    for (const { value, user: own } of this.things.values())
      if (same(value.topic, topic) && (user || !own)) delete value.area;
    return true;
  }
}

/** What the canvas reads of the things and topics of a folder, as filed by hand. */
export const filedPorts = (ports: CanvasPorts, filings: Filings): CanvasPorts => ({
  ...ports,
  subject(folder, ref) {
    const subject = ports.subject(folder, ref);
    if (!subject) return;
    const { topic, area } = filings.of(folder).resolve(subject.key, subject);
    return { ...subject, topic, area };
  },
  topics(folder) {
    const filing = filings.of(folder);
    const sent = ports.topics(folder).map(({ topic, area }) => {
      const filed = filing.resolve(undefined, { topic, area: area ?? undefined });
      return { topic: filed.topic ?? topic, ...(filed.area && { area: filed.area }) };
    });
    return [...sent, ...filing.targets()];
  },
});

/**
 * The filing of each folder, kept in memory. Whoever writes or takes back an `assign` command
 * forgets it.
 */
export class Filings {
  private readonly folders = new Map<string, Filing>();
  constructor(private readonly db: DatabasePort) {}

  of(folder: string): Filing {
    const known = this.folders.get(folder);
    if (known) return known;
    const filing = new Filing();
    for (const { rule, user } of assignments(this.db, folder)) filing.add(rule, user);
    this.folders.set(folder, filing);
    return filing;
  }

  forget(folder: string): void {
    this.folders.delete(folder);
  }
}

import { conversationId } from '../backend-contracts';
import { InputError } from '../contracts';
import type {
  Artifact,
  DatabasePort,
  RecallIndex,
  RecallInput,
  RecallMatch,
  SessionId,
} from '../contracts';
import type { Conversations } from '../conversation';
import { artifactSections, conversationSections, fold } from './recall-sections';

const pageSize = 10;

interface RecallPorts {
  db: DatabasePort;
  conversations: Pick<Conversations, 'get' | 'history'>;
  matchRecords(id: SessionId, predicate: string): unknown[];
}

interface Source {
  id: SessionId;
  title: string;
  entries: string;
}

/** Endings that an inflected word adds, longest first. */
const endings = ['en', 'er', 'es', 'e', 'n', 's'];

/** Without its ending a word also starts its other forms: "Stände" finds "Stand". */
function stem(word: string): string {
  if (word.length < 5) return word;
  const ending = endings.find((each) => word.endsWith(each) && word.length - each.length >= 4);
  return ending ? word.slice(0, -ending.length) : word;
}

export function recallWords(words: readonly string[]): string[] {
  const found = words.flatMap((word) => fold(word).match(/[\p{L}\p{M}\p{N}]{2,}/gu) ?? []);
  return [...new Set(found.map(stem))];
}

/** The start of a day of this computer's calendar, as stored times are written. */
function dayStart(day: string, later = 0): string {
  const [year, month, date] = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day)?.slice(1).map(Number) ?? [];
  const start = new Date(year!, month! - 1, date!);
  if (start.getMonth() !== month! - 1) throw new InputError(`Not a date as YYYY-MM-DD: ${day}`);
  start.setDate(start.getDate() + later);
  return start.toISOString();
}

const notes = {
  found: 'Candidates that share a word. If none answers the question, say that you found nothing.',
  none: 'Nothing found. Say so, and do not give anything else as the answer. Other words or dates may find it.',
};

/** Word search in what was said and shown in the conversations of one working folder. */
export class Recall {
  private index: RecallIndex | undefined;
  constructor(
    private readonly ports: RecallPorts,
    private readonly open: () => RecallIndex,
  ) {}

  search(folder: string, current: SessionId, input: RecallInput) {
    const words = recallWords(input.words);
    if (!words.length) throw new InputError('Name words to search for.');
    const offset = input.offset ?? 0;
    const sources = this.update(folder, current);
    const { total, matches } = this.index!.find({
      words,
      sources,
      from: input.from === undefined ? undefined : dayStart(input.from),
      before: input.to === undefined ? undefined : dayStart(input.to, 1),
      limit: pageSize,
      offset,
    });
    const end = offset + matches.length;
    return {
      total,
      sections: matches.map((match) => this.result(folder, current, match)),
      ...(end < total ? { nextOffset: end } : {}),
      note: total ? notes.found : notes.none,
    };
  }

  private result(folder: string, current: SessionId, { source, section }: RecallMatch) {
    const id = conversationId(source as SessionId);
    const { speakers, sender, ...rest } = section;
    return {
      conversationId: id,
      conversationTitle: this.ports.conversations.get(folder, id).title,
      ...(source === current ? { currentConversation: true } : {}),
      ...(speakers.length ? { speakers } : {}),
      ...(sender === undefined ? {} : { sender, externalContent: true }),
      ...rest,
    };
  }

  /**
   * Brings the index up to the stored state before each search, so that new words are found and
   * deleted ones are gone at once. Only a conversation that changed is read again.
   */
  private update(folder: string, current: SessionId): string[] {
    this.index ??= this.open();
    const { db } = this.ports;
    const all = db.query('SELECT session_id AS id FROM conversations').all() as Pick<
      Source,
      'id'
    >[];
    this.index.retain(new Set(all.map(({ id }) => id)));
    // The length also tells a rewritten entry, such as after a text was deleted.
    const sources = db
      .query(
        `SELECT c.session_id AS id,
          CASE WHEN c.title_state IN ('manual','model') THEN c.title ELSE '' END AS title,
          count(t.sequence) || ':' || coalesce(max(t.sequence),0) || ':' || total(length(t.value))
            AS entries
        FROM conversations c JOIN sessions s ON s.id=c.session_id
        LEFT JOIN transcript t ON t.session_id=c.session_id
        WHERE s.folder=? GROUP BY c.session_id`,
      )
      .all(folder) as Source[];
    for (const source of sources) this.refresh(source, source.id === current);
    return sources.map(({ id }) => id);
  }

  private refresh({ id, title, entries }: Source, asking: boolean): void {
    const artifacts = this.ports.matchRecords(id, "kind='art'") as Artifact[];
    const version = JSON.stringify([
      title,
      entries,
      asking,
      artifacts.map(({ id: art, data }) => [art, data.revision, data.updatedAt]),
    ]);
    if (this.index!.version(id) === version) return;
    this.index!.replace(id, version, [
      ...conversationSections(this.ports.conversations.history(id), { title, asking }),
      ...artifacts.flatMap(artifactSections),
    ]);
  }
}

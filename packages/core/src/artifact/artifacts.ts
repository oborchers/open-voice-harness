import type {
  Artifact,
  ArtifactData,
  ArtifactFile,
  ArtifactId,
  ArtifactSubject,
  Clock,
  Record as StateRecord,
  SessionId,
} from '../contracts';
import { InputError, mergeTexts, normalizeTopic } from '../contracts';
import { changedRange, replacePassages, type EditProblem, type TextEdit } from './edits';
import { imageFiles } from './images';
import { checkDiagram, type Spot } from './places';

interface ArtifactStorePort {
  record(id: string): StateRecord | undefined;
  matchRecords<T extends StateRecord>(id: SessionId, predicate: string): T[];
  putRecord(record: Artifact): void;
  transaction<T>(work: () => T): T;
}

type Author = ArtifactData['changedBy'];

/** What a file ID of a conversation names, or nothing for an unknown one. */
export type FileKind = (session: SessionId, id: string) => 'image' | 'file' | undefined;

/** A change to the revision that its author has seen. */
type ArtifactChange = { revision: number } & ({ edits: TextEdit[] } | { text: string });

type Problem = EditProblem | { code: 'stale_revision' | 'nothing_to_undo' | 'view_only' };

/** Why nothing was changed, in words for a model or an agent that tries again. */
interface Refusal {
  code: Problem['code'];
  edit?: number;
  count?: number;
  error: string;
}

interface ArtifactResult {
  /** The artifact as it is now. A problem leaves it untouched. */
  artifact: Artifact;
  problem?: Refusal;
}

const problems: Record<Problem['code'], string> = {
  empty_old: 'old is empty',
  text_not_found: 'old is not in the text',
  ambiguous_text: 'old occurs more than once; include more of the surrounding text',
  overlapping_edits: 'old overlaps another edit; combine them into one',
  stale_revision: 'The text has changed since that revision',
  nothing_to_undo: 'There is no change to take back',
  view_only: 'This is a file, which cannot be edited',
};

function refusal(problem: Problem): Refusal {
  const where = 'edit' in problem ? `Edit ${problem.edit}: ` : '';
  return { ...problem, error: `${where}${problems[problem.code]}. Nothing was changed.` };
}

/** A heading for the panel and its card. Longer titles are cut, not rejected. */
function heading(title: string): string {
  return Array.from(title.trim()).slice(0, 160).join('');
}

/** A version that another sender wrote stays marked, whatever the user and the model change later. */
function received({ kind, name }: Author, revision: number, time: string) {
  if (kind !== 'client') return {};
  return { received: { revision, sender: name ?? 'Unknown source', time } };
}

/**
 * The step or passage the text stands at. A sender's request carries its time. A tap of the
 * user only moves the step, so it sends no screen anywhere.
 */
function placed(
  before: ArtifactData['place'],
  spot: Spot,
  asked?: string,
): NonNullable<ArtifactData['place']> {
  if (!asked) return { ...before, ...spot };
  const step = spot.step ?? before?.step;
  return { ...spot, ...(step !== undefined && { step }), time: asked };
}

/** A copy to change. A change moves passages, so of the place only time and step stay. */
function withoutRange(data: ArtifactData): ArtifactData {
  if (!data.place) return { ...data };
  const { time, step } = data.place;
  return { ...data, place: { ...(time && { time }), ...(step !== undefined && { step }) } };
}

/** Texts shown beside a conversation. A conversation shows at most one of them. */
export class Artifacts {
  constructor(
    private readonly store: ArtifactStorePort,
    private readonly clock: Clock,
    private readonly fileKind: FileKind,
  ) {}
  /** Only the conversation that owns an artifact can reach it. */
  get(session: SessionId, id: string): Artifact | undefined {
    const record = this.store.record(id);
    if (!record?.id.startsWith('art_') || record.sessionId !== session) return;
    return record as Artifact;
  }
  /** The one artifact of a file. */
  forFile(session: SessionId, file: string): Artifact | undefined {
    return this.all(session).find(({ data }) => data.file?.id === file);
  }
  /** Texts written since then, shown or closed. */
  writtenSince(session: SessionId, time: string): Artifact[] {
    const all = this.store.matchRecords<Artifact>(session, "kind='art'");
    return all.filter(({ data }) => data.updatedAt >= time);
  }
  current(session: SessionId): Artifact | undefined {
    return this.store.matchRecords<Artifact>(session, "kind='art' AND state='open'")[0];
  }
  /** Every text of the conversation, the last written one first. */
  all(session: SessionId): Artifact[] {
    const all = this.store.matchRecords<Artifact>(session, "kind='art'");
    return all.sort(
      (a, b) => b.data.updatedAt.localeCompare(a.data.updatedAt) || b.id.localeCompare(a.id),
    );
  }
  /** Texts that are not shown, the last written one first. */
  closed(session: SessionId): Artifact[] {
    return this.all(session).filter(({ state }) => state === 'closed');
  }
  /**
   * A new text that must not cover the open one is kept closed. Its card opens it. A quiet one
   * came with a message, which already is its place in the inbox.
   */
  create(
    session: SessionId,
    input: {
      id: ArtifactId;
      title: string;
      text: string;
      file?: ArtifactFile;
      topic?: string;
      about?: ArtifactSubject[];
      changedBy: Author;
      closed?: boolean;
      quiet?: boolean;
    },
  ): Artifact {
    const { id, title, text, file, topic, about, changedBy, closed, quiet } = input;
    const data = {
      ...{ title: heading(title), text, revision: 1, changedBy },
      ...(about?.length && { about }),
      ...(file && { file }),
      ...(topic && { topic: normalizeTopic(topic) }),
    };
    // The summary of a file is what was read from it, not a text that someone wrote for OVH.
    if (!file) this.checkText(session, text);
    const updatedAt = this.clock.now();
    const artifact: Artifact = {
      id,
      sessionId: session,
      state: closed ? 'closed' : 'open',
      data: { ...data, updatedAt, ...(!quiet && received(changedBy, 1, updatedAt)) },
    };
    return closed ? this.put(artifact) : this.show(artifact);
  }
  /** With a spot the text is shown there, also when it is already open. */
  open(found: Artifact, spot?: Spot, by: 'user' | 'sender' = 'sender'): Artifact {
    if (!spot) return this.show({ ...found, state: 'open' });
    return this.store.transaction(() => {
      const artifact = this.get(found.sessionId, found.id)!;
      const asked = by === 'sender' ? this.clock.now() : undefined;
      const data = { ...artifact.data, place: placed(artifact.data.place, spot, asked) };
      const shown = this.show({ ...artifact, state: 'open', data });
      return shown.data === data ? shown : this.put({ ...shown, data });
    });
  }
  close(artifact: Artifact): Artifact {
    if (artifact.state === 'closed') return artifact;
    return this.put({ ...artifact, state: 'closed' });
  }
  /** The newest version that was in sight on a screen. It only rises, up to the current one. */
  seen(found: Artifact, revision: number): Artifact {
    return this.store.transaction(() => {
      const artifact = this.get(found.sessionId, found.id)!;
      const seenRevision = Math.min(revision, artifact.data.revision);
      if (seenRevision <= (artifact.data.seenRevision ?? 0)) return artifact;
      return this.put({ ...artifact, data: { ...artifact.data, seenRevision } });
    });
  }
  /** Changes the text and keeps the version before it. A closed artifact stays closed. */
  change(found: Artifact, change: ArtifactChange, changedBy: Author): ArtifactResult {
    return this.revise(found, change.revision, changedBy, ({ text }) => {
      const made =
        'text' in change
          ? { text: change.text, ranges: [changedRange(text, change.text)] }
          : replacePassages(text, change.edits);
      if ('problem' in made) return made.problem;
      // Undo restores what was stored, so only a change is checked.
      checkDiagram(made.text, text);
      return { text: made.text, lastEdits: made.ranges, previous: text };
    });
  }
  /**
   * What the user typed. It starts from the text that they had and keeps what others changed
   * meanwhile, so it needs no revision and no word of theirs is refused.
   */
  write(found: Artifact, { base, text }: { base: string; text: string }): ArtifactResult {
    return this.store.transaction(() => {
      const { revision } = this.get(found.sessionId, found.id)!.data;
      return this.revise(found, revision, { kind: 'user' }, (data) => {
        const merged = mergeTexts(base, text, data.text);
        const lastEdits = [changedRange(data.text, merged)];
        return { text: merged, lastEdits, previous: data.text };
      });
    });
  }
  /** Adds things that a text is about. One that it names already keeps its version. */
  about(found: Artifact, subjects: ArtifactSubject[]): Artifact {
    return this.store.transaction(() => {
      const artifact = this.get(found.sessionId, found.id)!;
      const about = artifact.data.about ?? [];
      const added = subjects.filter(({ ref }) => !about.some((known) => known.ref === ref));
      if (!added.length) return artifact;
      return this.put({
        ...artifact,
        data: { ...artifact.data, about: [...about, ...added] },
      });
    });
  }
  /** Restores the version before the last change. It reaches back one step only. */
  undo(found: Artifact, revision: number, changedBy: Author): ArtifactResult {
    return this.revise(found, revision, changedBy, ({ text, previous }) =>
      previous === undefined
        ? { code: 'nothing_to_undo' }
        : { text: previous, lastEdits: [changedRange(text, previous)] },
    );
  }
  private revise(
    found: Artifact,
    revision: number,
    changedBy: Author,
    next: (data: ArtifactData) => Pick<ArtifactData, 'text' | 'lastEdits' | 'previous'> | Problem,
  ): ArtifactResult {
    return this.store.transaction(() => {
      const artifact = this.get(found.sessionId, found.id)!;
      if (artifact.data.file) return { artifact, problem: refusal({ code: 'view_only' }) };
      const data = withoutRange(artifact.data);
      // A change keeps the version before it again. Undo leaves none.
      delete data.previous;
      if (data.revision !== revision)
        return { artifact, problem: refusal({ code: 'stale_revision' }) };
      const made = next(artifact.data);
      if ('code' in made) return { artifact, problem: refusal(made) };
      // Nothing to change keeps the step that undo can still take back.
      if (made.text === data.text) return { artifact };
      this.checkImages(artifact.sessionId, made.text);
      const updatedAt = this.clock.now();
      return {
        artifact: this.put({
          ...artifact,
          data: {
            ...data,
            ...made,
            revision: revision + 1,
            changedBy,
            updatedAt,
            ...received(changedBy, revision + 1, updatedAt),
          },
        }),
      };
    });
  }
  /** What a new text must hold before it is stored. */
  private checkText(session: SessionId, text: string): void {
    checkDiagram(text);
    this.checkImages(session, text);
  }
  /** A text shows only images of its own conversation. Every writer passes here. */
  private checkImages(session: SessionId, text: string): void {
    for (const id of imageFiles(text)) {
      const kind = this.fileKind(session, id);
      if (kind === 'image') continue;
      const reason = kind ? `${id} is not an image` : `This conversation has no file ${id}`;
      throw new InputError(`${reason}. Nothing was changed.`);
    }
  }
  private show(artifact: Artifact): Artifact {
    return this.store.transaction(() => {
      const open = this.current(artifact.sessionId);
      if (open?.id === artifact.id) return open;
      // The new one is reported first, so a client that follows never has none between them.
      const shown = this.put(artifact);
      if (open) this.close(open);
      return shown;
    });
  }
  private put(artifact: Artifact): Artifact {
    this.store.putRecord(artifact);
    return artifact;
  }
}

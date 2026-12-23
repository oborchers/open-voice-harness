import type {
  Artifact,
  ArtifactData,
  ArtifactId,
  Clock,
  Record as StateRecord,
  SessionId,
} from '../contracts';

interface ArtifactStorePort {
  record(id: string): StateRecord | undefined;
  matchRecords<T extends StateRecord>(id: SessionId, predicate: string): T[];
  putRecord(record: StateRecord): void;
  transaction<T>(work: () => T): T;
}

type Author = ArtifactData['changedBy'];

/** A heading for the panel and its card. Longer titles are cut, not rejected. */
function heading(title: string): string {
  return Array.from(title.trim()).slice(0, 160).join('');
}

/** Texts shown beside a conversation. A conversation shows at most one of them. */
export class Artifacts {
  constructor(
    private readonly store: ArtifactStorePort,
    private readonly clock: Clock,
  ) {}
  /** Only the conversation that owns an artifact can reach it. */
  get(session: SessionId, id: string): Artifact | undefined {
    const record = this.store.record(id);
    if (!record?.id.startsWith('art_') || record.sessionId !== session) return;
    return record as Artifact;
  }
  current(session: SessionId): Artifact | undefined {
    return this.store.matchRecords<Artifact>(session, "kind='art' AND state='open'")[0];
  }
  create(
    session: SessionId,
    input: { id: ArtifactId; title: string; text: string; changedBy: Author },
  ): Artifact {
    const { id, title, text, changedBy } = input;
    const data = { title: heading(title), text, revision: 1, changedBy };
    return this.show({
      id,
      sessionId: session,
      state: 'open',
      data: { ...data, updatedAt: this.clock.now() },
    });
  }
  open(artifact: Artifact): Artifact {
    return this.show({ ...artifact, state: 'open' });
  }
  close(artifact: Artifact): Artifact {
    if (artifact.state === 'closed') return artifact;
    return this.put({ ...artifact, state: 'closed' });
  }
  private show(artifact: Artifact): Artifact {
    return this.store.transaction(() => {
      const open = this.current(artifact.sessionId);
      if (open?.id === artifact.id) return open;
      if (open) this.close(open);
      return this.put(artifact);
    });
  }
  private put(artifact: Artifact): Artifact {
    this.store.putRecord(artifact);
    return artifact;
  }
}

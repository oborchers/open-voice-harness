import type {
  Clock,
  DatabasePort,
  Digest,
  FolderEvent,
  Identity,
  JsonValue,
  SessionId,
} from '../contracts';
import { Decisions } from '../decision';
import type { EventScope } from '../event-scope';
import type { Kernel, LoggedEvent } from '../kernel';

interface WorkspacePorts {
  db: DatabasePort;
  clock: Clock;
  ids: Identity;
  digest: Digest;
}

/** What belongs to a working folder rather than to one conversation. */
export class Workspace {
  readonly decisions: Decisions;
  constructor(
    private readonly kernel: Kernel,
    ports: WorkspacePorts,
  ) {
    this.decisions = new Decisions({
      ...ports,
      transaction: (work) => kernel.transaction(work),
      once: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, type, refs) => {
        this.announce(folder, type, refs, {});
      },
      record: (id) => kernel.record(id),
      topics: (folder) => recordTopics(ports.db, folder),
    });
  }
  /** Announces a change of the working folder. */
  announce(
    folder: string,
    type: FolderEvent['type'],
    refs: string[],
    data: JsonValue,
  ): FolderEvent {
    return this.kernel.transaction(() =>
      this.kernel.appendFolder(folder, type, 'runtime', refs, data),
    );
  }
  /** Conversation and folder events in the order of the log. */
  feed(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): LoggedEvent[] {
    return this.kernel.feed(after, limit, sessionId, scope);
  }
  subscribe(listener: (event: FolderEvent) => void): () => void {
    return this.kernel.subscribeFolder(listener);
  }
}

/** The topics of tasks, messages and artifacts in the conversations of a working folder. */
function recordTopics(db: DatabasePort, folder: string): string[] {
  const rows = db
    .query(
      `SELECT DISTINCT json_extract(records.value,'$.data.topic') AS topic FROM records
      JOIN sessions ON sessions.id=records.session_id
      WHERE sessions.folder=? AND json_type(records.value,'$.data.topic')='text'`,
    )
    .all(folder) as { topic: string }[];
  return rows.map(({ topic }) => topic);
}

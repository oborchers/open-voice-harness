import type { FolderEvent, JsonValue, SessionId } from '../contracts';
import type { EventScope } from '../event-scope';
import type { Kernel, LoggedEvent } from '../kernel';

/** What belongs to a working folder rather than to one conversation. */
export class Workspace {
  constructor(private readonly kernel: Kernel) {}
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

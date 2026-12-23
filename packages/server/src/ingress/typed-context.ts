import { markInboxRead, storedExternalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import { shownArtifact } from './voice-context';
import type {
  ConversationAttachments,
  ExternalEnvelope,
  ModelAttachmentSource,
  ModelProvider,
  ModelTurn,
  SessionId,
  TypedMessage,
} from '@ovh/core/contracts';

const cacheCharacters = 512 * 1024;
type Quoted = { id: string; revision: number; keepChoice?: boolean };

export class TypedContext {
  private cached: { before: number; text: string; until: number; quotes: Quoted[] } | undefined;
  constructor(
    private readonly options: {
      store: Store;
      session: SessionId;
      files: ConversationAttachments;
      now(): string;
    },
  ) {}
  invalidate(): void {
    this.cached = undefined;
  }
  private history(before: number) {
    const {
      session,
      store: { modelHistory },
    } = this.options;
    const asOf = Date.parse(this.options.now());
    const prefix =
      this.cached && this.cached.before <= before && asOf < this.cached.until
        ? this.cached
        : undefined;
    const quotes = [...(prefix?.quotes ?? [])];
    const history = [
      prefix?.text,
      ...modelHistory.before(session, (prefix?.before ?? 1) - 1, before, asOf, (quoted) =>
        quotes.push(quoted),
      ),
    ]
      .filter(Boolean)
      .join(',');
    this.cached =
      history.length <= cacheCharacters
        ? {
            before,
            text: history,
            quotes,
            until: prefix?.until ?? modelHistory.nextNoticeExpiry(session, asOf),
          }
        : undefined;
    const text = [history, ...modelHistory.lateReplies(session, before)].filter(Boolean).join(',');
    return { text, quotes };
  }
  private summary(message: TypedMessage, before: number) {
    const { store, session } = this.options;
    const { text, quotes } = this.history(before);
    const { summary } = store.conversation.read(session);
    const memory = summary === undefined ? '' : `,"summary":${JSON.stringify(summary)}`;
    const current = JSON.stringify(message.input);
    const { artifact } = shownArtifact(store, session, Number.MAX_SAFE_INTEGER);
    const shown = artifact ? `,"artifact":${JSON.stringify(artifact)}` : '';
    return {
      summary: this.envelope(
        message.id,
        `{"history":[${text}]${memory}${shown},"current":${current}}`,
      ),
      quotes,
    };
  }
  private envelope(id: string, text: string): ExternalEnvelope {
    return storedExternalEnvelope({
      id,
      source: 'user:typed',
      kind: 'typed',
      time: this.options.now(),
      text,
    });
  }
  private sources(message: TypedMessage, before: number): ModelAttachmentSource[] {
    const { store, session, files } = this.options;
    const current = new Set(message.input.attachments);
    const ids = new Set([...store.conversations.modelAttachmentIds(session, before), ...current]);
    return [...ids].map((id) => {
      const attachment = files.metadata(session, id);
      return {
        attachment,
        external: this.envelope(id, JSON.stringify({ attachment, trust: 'external' })),
        ...(!current.has(id) && { historical: true }),
        load: () => files.source(session, id).data,
      };
    });
  }
  turn(model: ModelProvider, message: TypedMessage) {
    const { store, session } = this.options;
    const before = store.conversations.typedSequence(session, message.id);
    const sources = this.sources(message, before);
    const lazy = model.turnWithAttachments?.bind(model);
    const attachments = lazy
      ? undefined
      : sources.map(({ load, ...source }) => ({ ...source, data: load() }));
    return async (input: ModelTurn, signal: AbortSignal, onText: (delta: string) => void) => {
      const { summary, quotes } = this.summary(message, before);
      const turn = {
        ...input,
        summary,
        ...(attachments && { attachments }),
      };
      const result = await (lazy
        ? lazy(turn, signal, onText, sources)
        : model.turn(turn, signal, onText));
      if (!signal.aborted) markInboxRead(store, session, quotes);
      return result;
    };
  }
}

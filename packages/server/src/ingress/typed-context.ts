import { storedExternalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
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

export class TypedContext {
  private cached: { before: number; text: string; until: number } | undefined;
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
  private history(before: number): string {
    const {
      session,
      store: { conversations },
    } = this.options;
    const at = this.options.now();
    const prefix =
      this.cached && this.cached.before <= before && Date.parse(at) < this.cached.until
        ? this.cached
        : undefined;
    const history = [
      prefix?.text,
      ...conversations.modelHistory.before(
        session,
        (prefix?.before ?? 1) - 1,
        before,
        Date.parse(at),
      ),
    ]
      .filter(Boolean)
      .join(',');
    this.cached =
      history.length <= cacheCharacters
        ? {
            before,
            text: history,
            until: prefix?.until ?? conversations.modelHistory.nextNoticeExpiry(session, at),
          }
        : undefined;
    return [history, ...conversations.modelHistory.lateReplies(session, before)]
      .filter(Boolean)
      .join(',');
  }
  private summary(message: TypedMessage, before: number): ExternalEnvelope {
    const { store, session } = this.options;
    const history = this.history(before);
    const { summary } = store.conversation.read(session);
    const memory = summary === undefined ? '' : `,"summary":${JSON.stringify(summary)}`;
    const current = JSON.stringify(message.input);
    return this.envelope(message.id, `{"history":[${history}]${memory},"current":${current}}`);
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
    return (input: ModelTurn, signal: AbortSignal, onText: (delta: string) => void) => {
      const turn = {
        ...input,
        summary: this.summary(message, before),
        ...(attachments && { attachments }),
      };
      return lazy ? lazy(turn, signal, onText, sources) : model.turn(turn, signal, onText);
    };
  }
}

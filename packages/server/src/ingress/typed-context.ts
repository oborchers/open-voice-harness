import { storedExternalEnvelope } from '@ovh/core';
import type { Carried, ReadRef, Store } from '@ovh/core';
import { artifactContext } from './voice-context';
import { localTime } from './local-time';
import type {
  AttachmentId,
  ConversationAttachments,
  Event,
  ExternalEnvelope,
  ModelAttachmentSource,
  ModelProvider,
  ModelTurn,
  SessionId,
  TypedMessage,
} from '@ovh/core/contracts';

const cacheCharacters = 512 * 1024;
const noText = '[No readable text was found in this HTML file.]';

export class TypedContext {
  private cached: { before: number; text: string; until: number; refs: ReadRef[] } | undefined;
  constructor(
    private readonly options: {
      store: Store;
      session: SessionId;
      files: ConversationAttachments;
      now(): string;
    },
  ) {}
  /** Drops the cached history when something that it quotes changed or was deleted. */
  observe({ sessionId, type, refs }: Event): void {
    if (sessionId !== this.options.session) return;
    const changed = type === 'record.changed' && refs.some((id) => /^(msg|task)_/.test(id));
    if (changed || type === 'artifact.deleted') this.cached = undefined;
  }
  private history(before: number): Carried<string> {
    const {
      session,
      store: { modelHistory },
    } = this.options;
    const asOf = Date.parse(this.options.now());
    const prefix =
      this.cached && this.cached.before <= before && asOf < this.cached.until
        ? this.cached
        : undefined;
    const refs = [...(prefix?.refs ?? [])];
    const history = [
      prefix?.text,
      ...modelHistory.before(session, (prefix?.before ?? 1) - 1, before, asOf, (quoted) =>
        refs.push(quoted),
      ),
    ]
      .filter(Boolean)
      .join(',');
    this.cached =
      history.length <= cacheCharacters
        ? {
            before,
            text: history,
            refs,
            until: prefix?.until ?? modelHistory.nextNoticeExpiry(session, asOf),
          }
        : undefined;
    const text = [history, ...modelHistory.lateReplies(session, before)].filter(Boolean).join(',');
    return { content: text, refs };
  }
  private summary(message: TypedMessage, before: number, zone: string): Carried<ExternalEnvelope> {
    const { store, session } = this.options;
    const history = this.history(before);
    const { summary } = store.conversation.read(session);
    const memory = summary === undefined ? '' : `,"summary":${JSON.stringify(summary)}`;
    const current = JSON.stringify(message.input);
    // Its members join the object below, so a conversation without texts adds nothing.
    const shown = artifactContext(store, session);
    const texts = JSON.stringify(shown.content).slice(1, -1);
    // Stands with the message, so the instructions stay the same and the provider can cache them.
    const now = JSON.stringify(localTime('This message is answered', this.options.now(), zone));
    return {
      content: this.envelope(
        message.id,
        `{"history":[${history.content}]${memory}${texts && `,${texts}`},"now":${now},"current":${current}}`,
      ),
      refs: [...history.refs, ...shown.refs],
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
    return [...ids]
      .filter((id) => this.there(id))
      .map((id) => {
        const attachment = files.metadata(session, id);
        return {
          attachment,
          external: this.envelope(id, JSON.stringify({ attachment, trust: 'external' })),
          ...(!current.has(id) && { historical: true }),
          // A model reads the extracted text of HTML. A PDF stays the file itself.
          load: () =>
            attachment.mediaType === 'text/html'
              ? Buffer.from(files.text(session, id) ?? noText).toString('base64')
              : files.source(session, id).data,
        };
      });
  }
  /** A file that was deleted has nothing left to send. */
  private there(id: AttachmentId): boolean {
    return this.options.files.availability(this.options.session, id) !== 'missing';
  }
  turn(model: ModelProvider, message: TypedMessage, zone: string) {
    const { store, session } = this.options;
    const before = store.conversations.typedSequence(session, message.id);
    const sources = this.sources(message, before);
    const lazy = model.turnWithAttachments?.bind(model);
    const attachments = lazy
      ? undefined
      : sources.map(({ load, ...source }) => ({ ...source, data: load() }));
    return async (input: ModelTurn, signal: AbortSignal, onText: (delta: string) => void) => {
      const { content: summary, refs } = this.summary(message, before, zone);
      // A tool of this turn can delete a file; the next step must not send it again.
      const left = ({ attachment }: { attachment: { id: AttachmentId } }) =>
        this.there(attachment.id);
      const turn = {
        ...input,
        summary,
        ...(attachments && { attachments: attachments.filter(left) }),
      };
      const result = await (lazy
        ? lazy(turn, signal, onText, sources.filter(left))
        : model.turn(turn, signal, onText));
      if (!signal.aborted) store.inbox.read.conveyed(session, refs, 'typed_turn');
      return result;
    };
  }
}

import { conversationId } from '../backend-contracts';
import { InputError, parseId, textPage } from '../contracts';
import type {
  Attempt,
  Clock,
  InboxDetail,
  InboxHidden,
  InboxItem,
  InboxKind,
  InboxReadChange,
  InboxSeen,
  InboxSeenReport,
  InboxResult,
  InboxStatus,
  InboxNotice,
  InboxPage,
  InboxReadFilter,
  MessageId,
  Task,
} from '../contracts';
import { Conflict } from '../kernel-errors';
import type { OperatorInboxStorePort } from './ports';
import { readMessageData } from '../validation';
import { inboxPageSize, type InboxRows } from './rows';
import { inboxDetailText } from './project';
import { fileAttachments, subject } from '../message';

type Lookup = Parameters<InboxRows['notices']>[0];
type Item = ReturnType<InboxRows['notices' | 'questions' | 'outcomes' | 'artifacts']>[number];
type Message = Exclude<Item, { period: string } | { revision: number }>;

function readCursor(kind: InboxKind, token: string | null): Lookup['before'] {
  if (token === null) return;
  if (kind === 'result') {
    const sequence = Number(token);
    if (/^[1-9]\d{0,15}$/.test(token) && Number.isSafeInteger(sequence)) return sequence;
  } else {
    const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\|((?:msg|art)_[A-Z0-9]{26})$/.exec(
      token,
    );
    if (match && Number.isFinite(Date.parse(match[1]!)))
      return { time: match[1]!, id: itemId(match[2]!) as MessageId };
  }
  throw new InputError('Invalid inbox cursor');
}

function cursorOf(item: Item) {
  return 'sequence' in item ? String(item.sequence) : `${item.time}|${item.id}`;
}

function itemId(id: string) {
  if (id.startsWith('task_')) return parseId('task', id);
  if (id.startsWith('call_')) return parseId('call', id);
  if (id.startsWith('art_')) return parseId('art', id);
  return parseId('msg', id);
}

/** Queued, handed off to the model, or accepted by it. An interrupted attempt is queued again. */
function delivery(item: Message, attempt: Attempt | undefined): Pick<InboxNotice, 'delivery'> {
  if (item.state === 'accepted' || attempt?.state === 'accepted' || attempt?.data.accepted)
    return { delivery: 'accepted' };
  return { delivery: attempt?.state === 'pending' ? 'handed_off' : 'queued' };
}

type Described = Omit<InboxResult, 'id' | 'kind' | 'state' | 'subject'>;

/** An outcome or a text of another sender: both carry a title of their own. */
function titled(item: Extract<Item, { subject: string }>, description: Described): InboxItem {
  const { subject: title, topic } = item;
  const titles = { subject: title, ...subject({ topic }) };
  if ('revision' in item) return { ...description, ...titles, id: item.id, kind: 'artifact' };
  const origin = { ...description.origin, sequence: item.sequence };
  return { ...description, ...titles, id: item.id, origin, kind: 'result', state: item.state };
}

/** The owner's optional view. Writes only owner preferences keyed by the original source and revision. */
export class OperatorInbox {
  constructor(
    private readonly store: OperatorInboxStorePort,
    private readonly folder: string,
    private readonly clock: Clock,
  ) {}

  private get rows() {
    return this.store.inbox;
  }

  private lookup(id: string | null): Lookup {
    return {
      reader: 'operator',
      folder: this.folder,
      session: null,
      id,
      offset: 0,
      now: this.clock.now(),
      history: true,
    };
  }

  page(kind: InboxKind, cursor: string | null, readState?: InboxReadFilter): InboxPage {
    const before = readCursor(kind, cursor);
    const lookup = {
      ...this.lookup(null),
      ...(before !== undefined && { before }),
      ...(readState && { readState }),
    };
    const rows =
      kind === 'notice'
        ? this.rows.notices(lookup)
        : kind === 'question'
          ? this.rows.questions(lookup)
          : kind === 'artifact'
            ? this.rows.artifacts(lookup)
            : this.rows.outcomes(lookup);
    const visible = rows.slice(0, inboxPageSize);
    return {
      items: visible.map((item) => this.describe(item)),
      ...(rows.length > inboxPageSize && { nextCursor: cursorOf(visible.at(-1)!) }),
    };
  }

  detail(id: string, offset: number): InboxDetail | undefined {
    const item = this.find(id);
    if (!item) return;
    const value = inboxDetailText(this.store, item);
    const { text, end } = textPage(value, offset, 4000);
    const message = id.startsWith('msg_')
      ? readMessageData(this.store.record(item.id)?.data)
      : undefined;
    const { options, files } = message ?? {};
    return {
      item: this.describe(item, true),
      text,
      ...(options?.length && { optionLabels: options.map(({ label }) => label) }),
      ...(files && { files: fileAttachments(item.sessionId, files) }),
      ...(end < value.length && { nextOffset: end }),
    };
  }

  hide(id: MessageId): InboxHidden | undefined {
    return this.store.transaction(() => {
      const row = this.rows.notices({ ...this.lookup(id), includeHidden: true })[0];
      if (!row) return;
      if (row.validity === 'current')
        throw new Conflict('Only outdated notices can be removed from the inbox');
      this.rows.hideNotice(id);
      this.store.recordEvent(row.sessionId, 'inbox.changed', {});
      return { id, hidden: true };
    });
  }

  private find(id: string): Item | undefined {
    const lookup = this.lookup(itemId(id));
    if (id.startsWith('msg_'))
      return this.rows.notices(lookup)[0] ?? this.rows.questions(lookup)[0];
    if (id.startsWith('art_')) return this.rows.artifacts(lookup)[0];
    return this.rows.outcomes(lookup)[0];
  }

  setRead(id: string, change: InboxReadChange): InboxItem | undefined {
    return this.store.transaction(() => {
      const item = this.find(id);
      if (!item) return;
      if (change.readRevision !== this.revision(item))
        throw new Conflict('Inbox content changed; open the current detail before marking it');
      this.rows.read.choose(
        item.sessionId,
        { id, revision: change.readRevision },
        change.readState,
      );
      return this.describe(item);
    });
  }

  /**
   * What the user saw on a visible page. Unknown entries and older versions are ignored. The
   * answer says how the others stand now, which stays unread where the user chose that.
   */
  seen({ items }: InboxSeenReport): InboxSeen {
    return this.store.transaction(() => ({
      items: items.flatMap(({ id, readRevision }) => {
        const item = this.find(id);
        if (!item || this.revision(item) !== readRevision) return [];
        this.rows.read.seen(item.sessionId, [{ id, revision: readRevision }]);
        return [this.describe(item)];
      }),
    }));
  }

  status(): InboxStatus {
    return this.store.transaction(() => this.statusNow());
  }

  private statusNow(): InboxStatus {
    const counts = this.rows.counts(this.lookup(null));
    return {
      unreadCount: Object.values(counts).reduce((total, { unread }) => total + unread, 0),
      counts,
    };
  }

  readAll(): InboxStatus {
    return this.store.transaction(() => {
      const changed = this.rows.markAllRead(this.lookup(null));
      const session = this.store.conversations.selected(this.folder);
      if (changed && session) this.store.recordEvent(session, 'inbox.changed', {});
      return this.statusNow();
    });
  }

  private revision(item: Item) {
    if ('sequence' in item) return item.sequence;
    return 'revision' in item ? item.revision : 0;
  }

  private describe(item: Item, detail = false): InboxItem {
    const { sessionId, time, source } = item;
    const origin = this.store.conversations.inboxOrigin(this.folder, conversationId(sessionId));
    const preview = textPage(item.text, 0, 160).text;
    const readRevision = this.revision(item);
    const description = {
      time,
      source: source ?? 'Unknown source',
      preview,
      readRevision,
      readState: this.rows.preferences.state(item.id, readRevision),
    };
    if ('subject' in item) return titled(item, { ...description, origin });
    const sequence = detail ? this.rows.messageSequence(sessionId, item.id) : undefined;
    const task =
      detail && item.taskId ? (this.store.record(item.taskId) as Task | undefined) : undefined;
    const message = {
      ...description,
      id: item.id,
      origin: { ...origin, ...(sequence !== undefined && { sequence }) },
      ...delivery(item, this.rows.deliveryAttempt(sessionId, item.id)),
      ...(item.sourceRef && { sourceRef: item.sourceRef }),
      ...(item.expiresAt && { expiresAt: item.expiresAt }),
      ...subject(item),
      ...(item.taskId && { taskId: item.taskId }),
      ...(task?.sessionId === sessionId && { taskTitle: textPage(task.data.title, 0, 160).text }),
    };
    return 'kind' in item
      ? { ...message, kind: item.kind }
      : {
          ...message,
          kind: 'notice',
          validity: item.validity,
        };
  }
}

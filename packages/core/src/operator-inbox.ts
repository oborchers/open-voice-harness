import { conversationId } from './backend-contracts';
import { InputError, parseId, textPage } from './contracts';
import type {
  Attempt,
  Clock,
  InboxDetail,
  InboxHidden,
  InboxItem,
  InboxKind,
  InboxReadChange,
  InboxStatus,
  InboxNotice,
  InboxPage,
  InboxReadFilter,
  MessageId,
  Task,
} from './contracts';
import { Conflict } from './kernel-errors';
import type { OperatorInboxStorePort } from './inbox-ports';
import { readMessageData } from './validation';
import { inboxPageSize, type InboxRows } from './inbox-rows';
import { inboxDetailText } from './project-inbox';

type Lookup = Parameters<InboxRows['notices']>[0];
type Item = ReturnType<InboxRows['notices' | 'questions' | 'outcomes']>[number];
type Message = Exclude<Item, { period: string }>;

function readCursor(kind: InboxKind, token: string | null): Lookup['before'] {
  if (token === null) return;
  if (kind === 'result') {
    const sequence = Number(token);
    if (/^[1-9]\d{0,15}$/.test(token) && Number.isSafeInteger(sequence)) return sequence;
  } else {
    const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\|(msg_[A-Z0-9]{26})$/.exec(token);
    if (match && Number.isFinite(Date.parse(match[1]!)))
      return { time: match[1]!, id: parseId('msg', match[2]!) };
  }
  throw new InputError('Invalid inbox cursor');
}

function cursorOf(item: Item) {
  return 'sequence' in item ? String(item.sequence) : `${item.time}|${item.id}`;
}

function itemId(id: string) {
  if (id.startsWith('task_')) return parseId('task', id);
  if (id.startsWith('call_')) return parseId('call', id);
  return parseId('msg', id);
}

function modelHandoffOf(data: Attempt['data'] | undefined) {
  if (data?.accepted) return 'accepted';
  if (data?.transportAccepted) return 'sent';
}

function delivery(
  item: Message,
  attempt: Attempt | undefined,
): Pick<InboxNotice, 'delivery' | 'modelHandoff'> {
  const state = attempt?.state ?? item.state;
  if (item.state === 'heard' || state === 'heard') return { delivery: 'heard' };
  if (item.state === 'context_accepted' || state === 'context_accepted')
    return { delivery: 'context_accepted' };
  const modelHandoff = modelHandoffOf(attempt?.data);
  if (item.state === 'uncertain' || state === 'uncertain' || state === 'interrupted')
    return { delivery: 'uncertain', ...(modelHandoff && { modelHandoff }) };
  return {
    delivery: modelHandoff ? 'handed_off' : 'queued',
    ...(modelHandoff && { modelHandoff }),
  };
}

/** The owner's optional view. Writes only owner preferences keyed by the original source and revision. */
export class OperatorInbox {
  constructor(
    private readonly store: OperatorInboxStorePort,
    private readonly folder: string,
    private readonly clock: Clock,
  ) {}

  private get rows() {
    return this.store.conversations.inbox;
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
          : this.rows.outcomes(lookup);
    const visible = rows.slice(0, inboxPageSize);
    return {
      items: visible.map((item) => this.describe(item)),
      ...(rows.length > inboxPageSize && { nextCursor: cursorOf(visible.at(-1)!) }),
    };
  }

  detail(id: string, offset: number): InboxDetail | undefined {
    const lookup = this.lookup(itemId(id));
    const item = id.startsWith('msg_')
      ? (this.rows.notices(lookup)[0] ?? this.rows.questions(lookup)[0])
      : this.rows.outcomes(lookup)[0];
    if (!item) return;
    const value = inboxDetailText(this.store, item);
    const { text, end } = textPage(value, offset, 4000);
    const options =
      'kind' in item ? readMessageData(this.store.record(item.id)?.data)?.options : undefined;
    return {
      item: this.describe(item, true),
      text,
      ...(options?.length && { optionLabels: options.map(({ label }) => label) }),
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

  private find(id: string) {
    const lookup = this.lookup(itemId(id));
    return id.startsWith('msg_')
      ? (this.rows.notices(lookup)[0] ?? this.rows.questions(lookup)[0])
      : this.rows.outcomes(lookup)[0];
  }

  setRead(id: string, change: InboxReadChange): InboxItem | undefined {
    return this.store.transaction(() => {
      const item = this.find(id);
      if (!item) return;
      if (change.readRevision !== this.revision(item))
        throw new Conflict('Inbox content changed; open the current detail before marking it');
      if (this.rows.preferences.state(id, change.readRevision) !== change.readState) {
        this.rows.preferences.set(id, change.readRevision, change.readState);
        this.store.recordEvent(item.sessionId, 'inbox.changed', {});
      }
      return this.describe(item);
    });
  }

  status(): InboxStatus {
    return this.store.transaction(() => this.statusNow());
  }

  private statusNow(): InboxStatus {
    const counts = this.rows.counts(this.lookup(null));
    return {
      unreadCount: counts.notice.unread + counts.question.unread + counts.result.unread,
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
    return 'sequence' in item ? item.sequence : 0;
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
    if ('period' in item)
      return {
        ...description,
        id: item.id,
        origin: { ...origin, sequence: item.sequence },
        kind: 'result',
        state: item.state,
        subject: item.subject,
      };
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
      ...(item.taskId && { taskId: item.taskId }),
      ...(task?.sessionId === sessionId && { taskTitle: textPage(task.data.title, 0, 160).text }),
    };
    return 'kind' in item
      ? { ...message, kind: 'question' }
      : {
          ...message,
          kind: 'notice',
          validity: item.validity,
          ...(item.topic && { topic: item.topic }),
        };
  }
}

import type { Clock, ConversationSummary, DatabasePort, HistoryItem, SessionId } from './contracts';
import { compactConversation } from './compaction';
import { parseConversationSummary } from './validation';

interface Entry extends HistoryItem {
  sequence: number;
}
interface Memory {
  through: number;
  summary?: import('./contracts').CompactionSummary;
  asOf?: string;
  stale?: boolean;
  budgetReportedAt?: number;
  journalTruncated?: boolean;
}
/** An incremental journal independent of the bounded provider restoration window. */
export class ConversationMemory {
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {}
  append(id: SessionId, role: HistoryItem['role'], text: string): void {
    if (!text) return;
    this.db.transaction(() => {
      const insert = this.db.query(
        'INSERT INTO conversation_entries(session_id,role,text) VALUES(?,?,?)',
      );
      let chunk = '';
      for (const character of text) {
        if (chunk.length + character.length > 500) {
          insert.run(id, role, chunk);
          chunk = '';
        }
        chunk += character;
      }
      insert.run(id, role, chunk);
      // Even an exhausted budget cannot grow an unsummarized journal indefinitely.
      const cutoff = this.db
        .query(
          'SELECT sequence FROM conversation_entries WHERE session_id=? ORDER BY sequence DESC LIMIT 1 OFFSET 6000',
        )
        .get(id) as { sequence: number } | null;
      if (cutoff) {
        this.db
          .query('DELETE FROM conversation_entries WHERE session_id=? AND sequence<=?')
          .run(id, cutoff.sequence);
        this.db
          .query(
            'INSERT INTO conversation_memory VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET value=excluded.value',
          )
          .run(id, JSON.stringify({ ...this.read(id), journalTruncated: true, stale: true }));
      }
    });
  }
  read(id: SessionId): Memory {
    const row = this.db
      .query('SELECT value FROM conversation_memory WHERE session_id=?')
      .get(id) as {
      value: string;
    } | null;
    const memory = row
      ? (JSON.parse(row.value) as Omit<Memory, 'summary'> & { summary?: ConversationSummary })
      : { through: 0 };
    const { summary, ...metadata } = memory;
    return { ...metadata, ...(summary ? { summary: compactConversation(summary, 12000) } : {}) };
  }
  hasPending(id: SessionId): boolean {
    return !!this.db
      .query('SELECT sequence FROM conversation_entries WHERE session_id=? AND sequence>? LIMIT 1')
      .get(id, this.read(id).through);
  }
  pending(id: SessionId): Entry[] {
    const rows = this.db
      .query(
        'SELECT sequence,role,text FROM conversation_entries WHERE session_id=? AND sequence>? ORDER BY sequence LIMIT 6000',
      )
      .all(id, this.read(id).through) as Entry[];
    const entries: Entry[] = [];
    for (const row of rows) {
      const previous = entries.at(-1);
      const merged = previous?.role === row.role && previous.text.length + row.text.length <= 2000;
      const candidate = merged
        ? [...entries.slice(0, -1), { ...row, text: previous.text + row.text }]
        : [...entries, row];
      if (JSON.stringify(candidate).length > 6000) break;
      entries.splice(0, entries.length, ...candidate);
    }
    return entries;
  }
  save(id: SessionId, through: number, summary: ConversationSummary, maxCharacters = 6000): void {
    const bounded = compactConversation(parseConversationSummary(summary), maxCharacters);
    const value = {
      ...this.read(id),
      through,
      summary: bounded,
      asOf: this.clock.now(),
      stale: false,
    };
    this.db.transaction(() => {
      this.db
        .query(
          'INSERT INTO conversation_memory VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET value=excluded.value',
        )
        .run(id, JSON.stringify(value));
      this.db
        .query('DELETE FROM conversation_entries WHERE session_id=? AND sequence<=?')
        .run(id, through);
    });
  }
  stale(id: SessionId): boolean {
    const memory = this.read(id);
    const now = Date.parse(this.clock.now());
    const report = now - (memory.budgetReportedAt ?? -Infinity) >= 3600000;
    const value = {
      ...memory,
      stale: true,
      budgetReportedAt: report ? now : memory.budgetReportedAt,
    };
    this.db
      .query(
        'INSERT INTO conversation_memory VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET value=excluded.value',
      )
      .run(id, JSON.stringify(value));
    return report;
  }
  /** Reserve before the request. Unknown outcomes keep the full reservation across restarts. */
  reserve(usd: number, maxUsdPerHour: number): number | undefined {
    return this.db.transaction(() => {
      const now = Date.parse(this.clock.now());
      this.db.query('DELETE FROM summary_charges WHERE time<=?').run(now - 3600000);
      const row = this.db
        .query('SELECT COALESCE(SUM(usd),0) AS total FROM summary_charges')
        .get() as { total: number };
      if (row.total + usd > maxUsdPerHour) return undefined;
      const charge = this.db
        .query('INSERT INTO summary_charges(time,usd) VALUES(?,?) RETURNING id')
        .get(now, usd) as { id: number };
      return charge.id;
    });
  }
  settle(charge: number, usd: number): void {
    this.db.query('UPDATE summary_charges SET usd=? WHERE id=?').run(usd, charge);
  }
}

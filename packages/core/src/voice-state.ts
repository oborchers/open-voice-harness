import type { Clock, DatabasePort, HistoryItem, SessionId, Digest } from './contracts';

interface VoiceData {
  token: string;
  callGen: number;
  awayAt: number | null;
  history: HistoryItem[];
  spentMs: number;
  openAt: number | null;
  providerOpens: number;
  lastOpenAt: number | null;
  idleOpens: number[];
}
/** Durable resume ownership and conservative conversation memory, never PCM. */
export class VoiceState {
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {}
  now(): number {
    return Date.parse(this.clock.now());
  }
  private read(id: SessionId): VoiceData {
    const row = this.db.query('SELECT value FROM voice_state WHERE session_id=?').get(id) as {
      value: string;
    } | null;
    const data = row ? (JSON.parse(row.value) as VoiceData) : undefined;
    return {
      token: '',
      awayAt: null,
      history: [],
      spentMs: 0,
      openAt: null,
      ...data,
      callGen: data?.callGen ?? 0,
      providerOpens: data?.providerOpens ?? 0,
      lastOpenAt: data?.lastOpenAt ?? null,
      idleOpens: data?.idleOpens ?? [],
    };
  }
  private write(id: SessionId, data: VoiceData): void {
    this.db
      .query(
        'INSERT INTO voice_state VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET value=excluded.value',
      )
      .run(id, JSON.stringify(data));
  }
  claim(
    id: SessionId,
    input: { token: string; resumeToken?: string; newStart?: boolean },
    digest: Digest,
  ) {
    const data = this.read(id);
    const resumed =
      input.resumeToken !== undefined && digest.hash(input.resumeToken) === data.token;
    const gap = data.awayAt === null ? 0 : this.now() - data.awayAt;
    data.token = digest.hash(input.token);
    data.awayAt = null;
    if (input.newStart && input.resumeToken === undefined) data.callGen++;
    if (input.newStart) {
      data.spentMs = 0;
      data.openAt = null;
      data.providerOpens = 0;
      data.lastOpenAt = null;
    }
    this.write(id, data);
    return { gap, resumed };
  }
  callGeneration(id: SessionId): number {
    return this.read(id).callGen;
  }
  recover(id: SessionId): void {
    const data = this.read(id);
    if (data.openAt === null) return;
    data.openAt = null;
    this.write(id, data);
  }
  connectionDelay(id: SessionId, minimumMs: number): number {
    const last = this.read(id).lastOpenAt;
    return last === null ? 0 : Math.max(0, last + minimumMs - this.now());
  }
  reserveProvider(id: SessionId, maxRenewals: number): boolean {
    const data = this.read(id);
    if (data.providerOpens > maxRenewals) return false;
    data.providerOpens++;
    data.lastOpenAt = this.now();
    this.write(id, data);
    return true;
  }
  stableProvider(id: SessionId): void {
    const data = this.read(id);
    data.providerOpens = 0;
    this.write(id, data);
  }
  reserveIdleProvider(id: SessionId, maxPerHour: number): boolean {
    const data = this.read(id),
      now = this.now();
    data.idleOpens = data.idleOpens.filter((opened) => opened > now - 3600000);
    if (data.idleOpens.length >= maxPerHour) return false;
    data.idleOpens.push(now);
    data.lastOpenAt = now;
    this.write(id, data);
    return true;
  }
  private accrue(data: VoiceData): void {
    if (data.openAt === null) return;
    const now = this.now();
    data.spentMs += Math.max(0, now - data.openAt);
    data.openAt = now;
  }
  budget(id: SessionId, open: boolean): number {
    const data = this.read(id);
    this.accrue(data);
    data.openAt = open ? this.now() : null;
    this.write(id, data);
    return data.spentMs;
  }
  away(id: SessionId): void {
    const data = this.read(id);
    data.awayAt = this.now();
    this.write(id, data);
  }
  transcript(id: SessionId, role: HistoryItem['role'], text: string): void {
    const data = this.read(id);
    this.accrue(data);
    const previous = data.history.at(-1);
    if (previous?.role === role) previous.text = (previous.text + text).slice(-4096);
    else data.history.push({ role, text: text.slice(-4096) });
    // Bound restoration by characters as well as messages.
    data.history = data.history.slice(-64);
    while (data.history.reduce((size, item) => size + item.text.length, 0) > 16000)
      data.history.shift();
    this.write(id, data);
  }
  history(id: SessionId): HistoryItem[] {
    return this.read(id).history;
  }
}

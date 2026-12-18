import type { ActiveVoiceTool, Call, Clock, DatabasePort, SessionId, Digest } from './contracts';
import { ConversationCalls } from './conversation-calls';
import { activeVoiceTool } from './contracts';
import { liveCalls } from './sqlite-schema';

interface VoiceData {
  token: string;
  callGen: number;
  deliveryGen: number;
  awayAt: number | null;
  spentMs: number;
  openAt: number | null;
  providerOpens: number;
  lastOpenAt: number | null;
  idleOpens: number[];
  transcriptStart?: { sequence: number; time: string };
  lastCallEnd?: { sequence: number; time: string };
}
export interface VoiceClaim {
  token: string;
  resumeToken?: string;
  newStart?: boolean;
  resumeOnly?: boolean;
}

/** Durable resume ownership and conservative conversation memory, never PCM. */
export class VoiceState {
  readonly calls: ConversationCalls;
  // Presence belongs to a running relay. A restart can leave a durable session marked live.
  private readonly attachedSince = new Map<SessionId, string>();
  private readonly sound = new Map<SessionId, { off: boolean; until: number | undefined }>();

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {
    this.calls = new ConversationCalls(db, clock);
  }
  hasLiveCalls(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}
           AND json_extract(value,'$.data.deferred') IS NULL LIMIT 1`,
      )
      .get(id);
  }
  activeTools(id: SessionId): ActiveVoiceTool[] {
    const rows = this.db
      .query(
        `SELECT value FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}`,
      )
      .all(id) as { value: string }[];
    return rows.flatMap(({ value }) => activeVoiceTool(JSON.parse(value) as Call) ?? []);
  }
  now(): number {
    return Date.parse(this.clock.now());
  }
  setSound(id: SessionId, off: boolean): void {
    const previous = this.sound.get(id);
    if (!previous && !off) return;
    const until = previous?.off && !off ? this.now() : previous?.until;
    this.sound.set(id, { off, until });
  }
  resetSound(id: SessionId): void {
    this.sound.delete(id);
  }
  silencedSince(id: SessionId, since: number): boolean {
    const state = this.sound.get(id);
    return (
      state !== undefined && (state.off || (state.until !== undefined && state.until >= since))
    );
  }
  attached(id: SessionId): void {
    if (!this.attachedSince.has(id)) this.attachedSince.set(id, this.clock.now());
  }
  detached(id: SessionId): void {
    this.attachedSince.delete(id);
  }
  since(id: SessionId): string | undefined {
    return this.attachedSince.get(id);
  }
  private read(id: SessionId): VoiceData {
    const row = this.db.query('SELECT value FROM voice_state WHERE session_id=?').get(id) as {
      value: string;
    } | null;
    const data = row ? (JSON.parse(row.value) as VoiceData) : undefined;
    return {
      token: '',
      awayAt: null,
      spentMs: 0,
      openAt: null,
      ...data,
      callGen: data?.callGen ?? 0,
      deliveryGen:
        data?.deliveryGen ?? Math.max(data?.callGen ?? 0, Number(!!data?.transcriptStart)),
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
  claim(id: SessionId, input: VoiceClaim, digest: Digest) {
    const data = this.read(id);
    const resumed =
      input.resumeToken !== undefined && digest.hash(input.resumeToken) === data.token;
    if (input.resumeOnly && !resumed) return;
    const gap = data.awayAt === null ? 0 : this.now() - data.awayAt;
    data.token = digest.hash(input.token);
    data.awayAt = null;
    if (!resumed || !data.transcriptStart) data.transcriptStart = this.transcriptBoundary(id);
    if (!resumed) data.deliveryGen++;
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
  transcriptStart(id: SessionId): VoiceData['transcriptStart'] {
    return this.read(id).transcriptStart;
  }
  callGeneration(id: SessionId): number {
    return this.read(id).callGen;
  }
  deliveryGeneration(id: SessionId): number {
    return this.read(id).deliveryGen;
  }
  /** Messages created after hangup belong to the next delivery window. */
  messageGeneration(id: SessionId): number {
    const data = this.read(id);
    return data.deliveryGen + Number(data.deliveryGen > 0 && !data.token);
  }
  private transcriptBoundary(id: SessionId) {
    const { sequence } = this.db
      .query('SELECT coalesce(max(sequence),0) AS sequence FROM transcript WHERE session_id=?')
      .get(id) as { sequence: number };
    return { sequence, time: this.clock.now() };
  }
  endCall(id: SessionId): void {
    const data = this.read(id);
    data.token = '';
    data.lastCallEnd = this.transcriptBoundary(id);
    this.write(id, data);
  }
  lastCallEnd(id: SessionId) {
    return this.read(id).lastCallEnd;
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
  reserveProvider(id: SessionId, maxRenewals?: number): boolean {
    const data = this.read(id);
    if (maxRenewals !== undefined && data.providerOpens > maxRenewals) return false;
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
    if (maxPerHour > 0) {
      data.idleOpens = data.idleOpens.filter((opened) => opened > now - 3600000);
      if (data.idleOpens.length >= maxPerHour) return false;
      data.idleOpens.push(now);
    }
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
  checkpoint(id: SessionId): void {
    const data = this.read(id);
    if (data.openAt === null) return;
    this.accrue(data);
    this.write(id, data);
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
}

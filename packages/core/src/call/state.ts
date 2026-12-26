import type { Clock, DatabasePort, SessionId, Digest } from '../contracts';
import { ConversationCalls } from './calls';

type Versions = readonly { id: string; revision: number }[];

interface VoiceData {
  /** The resume token the browser has shown that it holds. */
  token: string;
  /** The token of the last welcome, until the browser's next message proves it arrived. */
  pending?: string | undefined;
  callId: string;
  previousCallId: string;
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
  /** Becomes the call ID when this claim starts a new call. A resume keeps the current one. */
  callId: string;
  resumeToken?: string;
  newStart?: boolean;
  resumeOnly?: boolean;
}

/** Durable resume ownership and conservative conversation memory, never PCM. */
export class VoiceState {
  readonly calls: ConversationCalls;
  // Presence belongs to a running relay. A restart can leave a durable session marked live.
  private readonly attachedSince = new Map<SessionId, string>();
  // Task results by call ID: the provider connection whose silent context holds one, or spoken.
  private readonly resultsInContext = new Map<string, number>();
  private resultOffer: (() => void) | undefined;

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {
    this.calls = new ConversationCalls(db, clock);
  }
  now(): number {
    return Date.parse(this.clock.now());
  }
  /** The silent context of provider connection `providerGen` now holds this Task result. */
  resultInContext(callId: string, providerGen: number): void {
    this.resultsInContext.set(callId, providerGen);
  }
  holdsResult(callId: string, providerGen: number): boolean {
    return this.resultsInContext.get(callId) === providerGen;
  }
  /** The full text of this Task result goes to the model with its announcement. */
  markResultSpoken(callId: string): void {
    this.resultsInContext.set(callId, -1);
  }
  resultWasSpoken(callId: string): boolean {
    return this.resultsInContext.get(callId) === -1;
  }
  private readonly artifactsInContext = new Map<string, string>();
  /** Provider connection `providerGen` now holds this revision of a shown text. */
  artifactInContext(id: string, revision: number, providerGen: number): void {
    this.artifactsInContext.set(id, `${providerGen}:${revision}`);
  }
  holdsArtifact(id: string, revision: number, providerGen: number): boolean {
    return this.artifactsInContext.get(id) === `${providerGen}:${revision}`;
  }
  private readonly briefs = new Map<SessionId, { providerGen: number; refs: Versions }>();
  /** The versions that the state brief of provider connection `providerGen` carries. */
  holdBrief(id: SessionId, providerGen: number, refs: Versions): void {
    this.briefs.set(id, { providerGen, refs });
  }
  /** Gives them out once, to the connection that they were put together for. */
  takeBrief(id: SessionId, providerGen: number): Versions {
    const brief = this.briefs.get(id);
    if (brief?.providerGen !== providerGen) return [];
    this.briefs.delete(id);
    return brief.refs;
  }
  /** The silent context path lets the announcement ask it to place a result first. */
  useResultOffer(offer: (() => void) | undefined): void {
    this.resultOffer = offer;
  }
  offerResults(): void {
    this.resultOffer?.();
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
      callId: data?.callId ?? '',
      previousCallId: data?.previousCallId ?? '',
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
    const held = input.resumeToken === undefined ? undefined : digest.hash(input.resumeToken);
    // A browser that presents the unconfirmed token has received it.
    const confirms = held !== undefined && held === data.pending;
    const resumed = confirms || (held !== undefined && held === data.token);
    if (input.resumeOnly && !resumed) return;
    const gap = data.awayAt === null ? 0 : this.now() - data.awayAt;
    if (confirms) data.token = held;
    else if (!resumed) data.token = '';
    // A welcome can be lost, so the confirmed token stays valid beside the new one.
    data.pending = digest.hash(input.token);
    data.awayAt = null;
    if (!resumed || !data.transcriptStart) data.transcriptStart = this.transcriptBoundary(id);
    if (!resumed) {
      data.previousCallId = data.callId;
      data.callId = input.callId;
    }
    if (input.newStart) {
      data.spentMs = 0;
      data.openAt = null;
      data.providerOpens = 0;
      data.lastOpenAt = null;
    }
    this.write(id, data);
    return { gap, resumed };
  }
  /** The browser has its welcome: only the token it names resumes the call from now on. */
  confirmResume(id: SessionId): void {
    const data = this.read(id);
    if (!data.pending) return;
    data.token = data.pending;
    delete data.pending;
    this.write(id, data);
  }
  transcriptStart(id: SessionId): VoiceData['transcriptStart'] {
    return this.read(id).transcriptStart;
  }
  /** The current call, or the last one after hangup. Empty before the first call. */
  callId(id: SessionId): string {
    return this.read(id).callId;
  }
  /**
   * The call that messages belong to. `previousCallId` is empty during the first call.
   * `betweenCalls` is true after hangup or connection loss: such messages may enter the next call.
   */
  callState(id: SessionId) {
    const { callId, previousCallId, token, pending, awayAt } = this.read(id);
    const ended = !token && !pending;
    return { callId, previousCallId, betweenCalls: callId !== '' && (ended || awayAt !== null) };
  }
  private transcriptBoundary(id: SessionId) {
    const { sequence } = this.db
      .query('SELECT coalesce(max(sequence),0) AS sequence FROM transcript WHERE session_id=?')
      .get(id) as { sequence: number };
    return { sequence, time: this.clock.now() };
  }
  endCall(id: SessionId): void {
    this.resultsInContext.clear();
    const data = this.read(id);
    data.token = '';
    delete data.pending;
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

export function removeVoiceState(db: DatabasePort, id: SessionId): void {
  db.query('DELETE FROM voice_state WHERE session_id=?').run(id);
}

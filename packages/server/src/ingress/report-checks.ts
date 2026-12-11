import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';
import type { ReportConfig } from '@ovh/core/contracts';
interface Finding {
  check: string;
  seq: number;
  detail: string;
}
type Thresholds = Required<Omit<ReportConfig, 'liveUsdPerMinute'>>;

/** Each provider interval is fenced. PCM delivery alone is never speech evidence. */
export class ReportChecks {
  readonly findings: Finding[] = [];
  private provider = -1;
  private client = -1;
  private open = false;
  private paid = true;
  private prompted = false;
  private quietAt = 0;
  private speaking = false;
  private playing = false;
  private speechAt = -Infinity;
  private backlogAt: number | undefined;
  private epoch: unknown;
  private readonly reported = new Set<string>();
  private readonly calls = new Set<string>();
  constructor(
    private readonly t: Thresholds,
    private readonly policy: { closeAfterSeconds: number; idleEnabled: boolean },
  ) {}
  private flag(check: string, event: Event, detail: string): void {
    if (this.reported.has(check)) return;
    this.reported.add(check);
    this.findings.push({ check, seq: event.seq, detail });
  }
  event(e: Event, correlatedSpeech = false): void {
    const now = Date.parse(e.time);
    this.boundary(e, now);
    this.work(e);
    if (e.providerGen !== this.provider) return;
    if (e.type === 'provider.opened') this.paid = eventData(e)['usdPerMinute'] !== 0;
    this.input(e);
    this.output(e);
    this.measure(e);
    if (e.type === 'playback.diagnostic') this.backlog(e);
    this.inactivity(e, correlatedSpeech);
    if (e.type === 'live.closed' || e.type === 'provider.close_requested') this.open = false;
  }
  private input(e: Event): void {
    const d = eventData(e),
      now = Date.parse(e.time);
    if (e.type === 'live.transcript') {
      if (d['role'] === 'user') this.prompted = true;
      if (d['role'] === 'assistant' && !this.prompted)
        this.flag(
          'unsolicited_output',
          e,
          'Assistant output without fresh user input or a spoken message after start.',
        );
      this.quietAt = now;
    }
    if (e.type === 'playback.activity') {
      this.speaking = d['speaking'] === true;
      this.quietAt = now;
      if (this.speaking) {
        this.prompted = true;
        this.speechAt = now;
      }
    }
    if (e.type === 'live.userActivity') {
      this.prompted = true;
      this.quietAt = now;
      this.speechAt = now;
    }
    if (e.type === 'live.injectAck' && d['mode'] === 'spoken') this.prompted = true;
  }
  private output(e: Event): void {
    const d = eventData(e),
      now = Date.parse(e.time);
    if (e.type === 'playback.media_output') {
      const playing = d['playing'] === true;
      if (playing && !this.prompted)
        this.flag('unsolicited_output', e, 'Rendered output without fresh input after start.');
      if (playing || this.playing) this.quietAt = now;
      this.playing = playing;
    }
  }
  private inactivity(e: Event, correlatedSpeech: boolean): void {
    const now = Date.parse(e.time);
    const reason = eventData(e)['reason'];
    if (
      e.type === 'playback.clear' &&
      !correlatedSpeech &&
      !this.speaking &&
      reason !== 'manual' &&
      reason !== 'device' &&
      now - this.speechAt > this.t.falseStopWindowMs
    )
      this.flag(
        'false_stop',
        e,
        'Playback cleared without recent detected user speech (manual stops may be intentional).',
      );
    this.idleChecks(e, now);
  }
  finish(last: Event | undefined, asOf: string) {
    const gapMs = last ? Math.max(0, Date.parse(asOf) - Date.parse(last.time)) : 0;
    if (last && this.open && gapMs > 0)
      this.idleChecks(
        last,
        Date.parse(asOf),
        ` Unconfirmed after log end, ${(gapMs / 1000).toFixed(1)} seconds since the last event.`,
      );
    return {
      asOf,
      lastEventAt: last?.time ?? null,
      unobservedMs: gapMs,
      providerState: this.provider < 0 ? 'unknown' : this.open ? 'open_unconfirmed' : 'closed',
      runtimeLiveness: 'unknown',
      note: 'Retained events cannot establish whether the runtime is still running. No heartbeat or process observation is available.',
    };
  }
  private idleChecks(e: Event, now: number, qualifier = ''): void {
    const idle = this.open && !this.speaking && !this.playing && !this.calls.size;
    const quiet = (now - this.quietAt) / 1000;
    if (
      idle &&
      this.policy.idleEnabled &&
      quiet > this.policy.closeAfterSeconds + this.t.silenceGraceSeconds
    )
      this.flag(
        'missing_idle_close',
        e,
        `No idle closure recorded after ${quiet.toFixed(1)} seconds without observed activity.${qualifier}`,
      );
    if (idle && this.paid && quiet > this.t.inactiveProviderSeconds)
      this.flag(
        'inactive_open_provider',
        e,
        `No provider close recorded for ${quiet.toFixed(1)} seconds without observed activity.${qualifier}`,
      );
  }
  private boundary(e: Event, now: number): void {
    if (e.type === 'connection.provider') {
      this.provider = e.providerGen;
      this.prompted = false;
      this.speechAt = -Infinity;
      this.open = true;
      this.paid = true;
      this.quietAt = now;
      this.speaking = this.playing = false;
      this.backlogAt = undefined;
      this.reported.clear();
    }
    if (e.type === 'connection.client' && e.clientGen !== this.client) {
      this.client = e.clientGen;
      this.prompted = false;
      this.speechAt = -Infinity;
      this.backlogAt = undefined;
    }
  }
  private work(e: Event): void {
    if (e.type !== 'record.changed') return;
    const d = eventData(e);
    const id = String(d['id']);
    if (!id.startsWith('call_')) return;
    if (['requested', 'running'].includes(String(d['state']))) this.calls.add(id);
    else this.calls.delete(id);
    this.quietAt = Date.parse(e.time);
  }
  private measure(e: Event): void {
    const d = eventData(e);
    const n = d['latencyMs'];
    const muted = d['rtcMutedOutputMs'];
    if (
      e.type === 'playback.diagnostic' &&
      typeof muted === 'number' &&
      muted > this.t.rtcMutedOutputSeconds * 1000
    )
      this.flag(
        'sustained_muted_output',
        e,
        `Output muted while sound is received for ${(muted / 1000).toFixed(1)} seconds after speech end at ${e.time} (limit ${this.t.rtcMutedOutputSeconds} seconds).`,
      );

    if (e.type === 'wake.ready' && typeof n === 'number' && n > this.t.wakeReadyMs)
      this.flag('slow_wake', e, `${n} ms until provider ready.`);
    if (e.type === 'wake.first_output' && typeof n === 'number' && n > this.t.firstWordMs)
      this.flag('slow_first_word', e, `${n} ms until first observed output after wake.`);
  }
  private backlog(e: Event): void {
    const d = eventData(e);
    if (
      typeof d['queueSamples'] !== 'number' ||
      typeof d['sampleRate'] !== 'number' ||
      d['sampleRate'] <= 0
    )
      return;
    if (this.epoch !== d['playbackEpoch']) {
      this.backlogAt = undefined;
      this.epoch = d['playbackEpoch'];
    }
    const ms = (d['queueSamples'] * 1000) / d['sampleRate'];
    if (ms <= this.t.backlogMs) {
      this.backlogAt = undefined;
      return;
    }
    const now = Date.parse(e.time);
    this.backlogAt ??= now;
    if (now - this.backlogAt >= this.t.sustainedBacklogSeconds * 1000)
      this.flag(
        'sustained_backlog',
        e,
        `${ms.toFixed(0)} ms queued for at least ${this.t.sustainedBacklogSeconds} seconds.`,
      );
  }
}

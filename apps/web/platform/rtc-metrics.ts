import type { AudioControl } from '@ovh/core/contracts';

type Metrics = Omit<
  Extract<AudioControl, { type: 'webrtc_stats' }>,
  'type' | 'clientGen' | 'providerGen' | 'playbackEpoch' | 'time'
>;
type Row = { id: string; type: string; kind?: string; [key: string]: unknown };

/** Only accepted payloads in the active audio section count, never video or rejected media. */
export function negotiatedAudio(sdp: string): Metrics {
  const audio = sdp.split(/(?=^m=)/m).find((part) => /^m=audio (?!0 )/m.test(part)) ?? '';
  const payloads = audio.split(/\r?\n/)[0]?.split(' ').slice(3) ?? [];
  const codecs = payloads.map((pt) => {
    const codec = new RegExp(`^a=rtpmap:${pt} ([^/]+)`, 'im').exec(audio)?.[1]?.toLowerCase();
    return { pt, codec };
  });
  const opus = codecs.filter((c) => c.codec === 'opus');
  return {
    opus: opus.length > 0,
    fec: opus.some(({ pt }) =>
      new RegExp(`^a=fmtp:${pt} .*\\buseinbandfec=1(?:;|\\s|$)`, 'im').test(audio),
    ),
    red: codecs.some((c) => c.codec === 'red'),
    transportCc:
      /^a=extmap:\d+(?:\/\w+)? .*transport-wide-cc/im.test(audio) &&
      codecs.some(({ pt }) =>
        new RegExp(`^a=rtcp-fb:(?:${pt}|\\*) transport-cc\\s*$`, 'im').test(audio),
      ),
  };
}
function reference(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function number(row: Row | undefined, key: string): number | undefined {
  const value = row?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function delta(row: Row, old: Row | undefined, key: string): number | undefined {
  const a = number(row, key),
    b = number(old, key);
  return a !== undefined && b !== undefined && a >= b ? a - b : undefined;
}
function ratio(a: number | undefined, b: number | undefined, scale = 1): number | undefined {
  return a !== undefined && b !== undefined && b > 0 ? (a / b) * scale : undefined;
}
function put(result: Metrics, key: keyof Metrics, value: number | undefined): void {
  if (value !== undefined && Number.isFinite(value) && value >= 0)
    Object.assign(result, { [key]: value });
}

/** One interval per second. Counter baselines are local to each peer and stats object. */
export class RtcMetrics {
  private at: number | undefined;
  private previous = new Map<string, Row>();
  private metadata: Metrics = {};
  constructor(private readonly started: number) {}
  answer(sdp: string): void {
    Object.assign(this.metadata, negotiatedAudio(sdp));
  }
  receiverTarget(value: number | undefined): void {
    if (value !== undefined) this.metadata.jitterBufferRequestedMs = value;
  }
  connected(now: number): void {
    this.metadata.iceConnectedMs ??= Math.max(0, now - this.started);
  }
  sound(now: number): void {
    this.metadata.firstAudioMs ??= Math.max(0, now - this.started);
  }
  sample(stats: RTCStatsReport, now: number): Metrics | undefined {
    if (this.at !== undefined && now - this.at < 1000) return;
    const result: Metrics = { ...this.metadata };
    const interval = this.at === undefined ? undefined : now - this.at;
    put(result, 'intervalMs', interval);
    const rows: Row[] = [];
    stats.forEach((row: Row) => rows.push(row));
    const incoming = rows.find((r) => r.type === 'inbound-rtp' && r.kind === 'audio');
    if (incoming) this.inbound(incoming, result, interval);
    const outgoing = rows.find((r) => r.type === 'outbound-rtp' && r.kind === 'audio');
    if (outgoing)
      put(
        result,
        'sendBitrate',
        ratio(delta(outgoing, this.previous.get(outgoing.id), 'bytesSent'), interval, 8000),
      );
    const transport = stats.get(
      reference(incoming?.['transportId'] ?? outgoing?.['transportId']),
    ) as Row | undefined;
    const pair = stats.get(reference(transport?.['selectedCandidatePairId'])) as Row | undefined;
    put(result, 'rttMs', ratio(number(pair, 'currentRoundTripTime'), 1, 1000));
    const source = rows.find((r) => r.type === 'media-source' && r.kind === 'audio');
    for (const [field, key] of [
      ['erlDb', 'echoReturnLoss'],
      ['erleDb', 'echoReturnLossEnhancement'],
    ] as const) {
      const value = number(source, key);
      if (value !== undefined) result[field] = value;
    }
    this.at = now;
    this.previous = new Map(rows.map((r) => [r.id, { ...r }]));
    return result;
  }
  /**
   * How long the sound given out since the last sample had waited in the receive buffer, on
   * average. That is only an estimate of what still waits there; the statistics report no fill level.
   */
  delayEstimate(stats: RTCStatsReport): number | undefined {
    let row: Row | undefined;
    stats.forEach((entry: Row) => {
      if (entry.type === 'inbound-rtp' && entry.kind === 'audio') row ??= entry;
    });
    const old = row && this.previous.get(row.id);
    if (!row || !old) return;
    const emitted = delta(row, old, 'jitterBufferEmittedCount');
    const delay = ratio(delta(row, old, 'jitterBufferDelay'), emitted, 1000);
    // No buffer of a call holds more; a wrong value must not keep the answer silent.
    return delay === undefined ? undefined : Math.min(delay, 3000);
  }
  private inbound(row: Row, result: Metrics, interval: number | undefined): void {
    const old = this.previous.get(row.id);
    const emitted = delta(row, old, 'jitterBufferEmittedCount');
    put(result, 'jitterBufferMs', ratio(delta(row, old, 'jitterBufferDelay'), emitted, 1000));
    put(
      result,
      'jitterBufferTargetMs',
      ratio(delta(row, old, 'jitterBufferTargetDelay'), emitted, 1000),
    );
    // A stream without packets is filled in. Safari then counts more filled than received samples,
    // and a share above one would fail the whole measurement.
    const concealed = ratio(
      delta(row, old, 'concealedSamples'),
      delta(row, old, 'totalSamplesReceived'),
    );
    put(result, 'concealmentRatio', concealed === undefined ? undefined : Math.min(1, concealed));
    const lost = delta(row, old, 'packetsLost'),
      received = delta(row, old, 'packetsReceived');
    put(
      result,
      'packetLossRatio',
      ratio(lost, lost !== undefined && received !== undefined ? lost + received : undefined),
    );
    put(result, 'jitterMs', ratio(number(row, 'jitter'), 1, 1000));
    put(result, 'receiveBitrate', ratio(delta(row, old, 'bytesReceived'), interval, 8000));
  }
}

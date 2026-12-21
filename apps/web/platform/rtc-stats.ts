import { selectedPair } from './rtc-startup';
import { receiverAudio } from './rtc-output';
import type { RtcMeter } from './rtc-meter';
import { browserScheduler } from './network';
import type { Scheduler } from '@ovh/core/contracts';
import type { RtcContext } from './rtc-context';
import { receipt, output, diagnostic } from './rtc-receipt';

export interface RtcEnvironment {
  peer(): RTCPeerConnection;
  audioCodecs?(): RTCRtpCodec[];
  audio(): HTMLAudioElement;
  meter(stream: MediaStream): RtcMeter;
  stream(track: MediaStreamTrack): MediaStream;
  scheduler: Scheduler;
  now(): number;
  hidden?(): boolean;
}
export const rtcEnvironment: Omit<RtcEnvironment, 'meter'> = {
  peer: () => new RTCPeerConnection(),
  audioCodecs: () => RTCRtpReceiver.getCapabilities?.('audio')?.codecs ?? [],
  audio: () => document.createElement('audio'),
  stream: (track) => new MediaStream([track]),
  scheduler: browserScheduler,
  now: () => performance.now(),
  hidden: () => document.hidden,
};

/** Direct RTC media with receiver counters and no answer-specific source position. */

export async function observe(c: RtcContext, peer: RTCPeerConnection): Promise<void> {
  try {
    const stats = await peer.getStats();
    if (peer !== c.peer) return;
    if (!c.pairObserved) {
      const pair = selectedPair(stats);
      if (pair) {
        c.pairObserved = true;
        c.events.startup?.('ice_pair_selected', { selectedPair: pair });
      }
    }
    const metrics = c.metrics?.sample(stats, c.environment.now());
    if (metrics) {
      c.volume?.erle(metrics.erleDb);
      c.send({
        type: 'webrtc_stats',
        ...c.generations(),
        time: c.environment.now(),
        ...metrics,
      });
    }
    const row = receiverAudio(stats);
    if (row) sample(c, row, stats);
  } catch {
    if (peer === c.peer) c.events.error();
  } finally {
    if (peer === c.peer) c.schedule(peer);
  }
}
export function sample(c: RtcContext, row: RTCInboundRtpStreamStats, stats: RTCStatsReport): void {
  const time = c.environment.now();
  if (!c.meter) return;
  sampleOutput(c, row, time);
  const sound = c.meter.rms() > c.silenceRms;
  if (sound) {
    c.lastSound = time;
    c.metrics?.sound(time);
  }
  const active = sound || (c.lastSound > 0 && time - c.lastSound < c.silenceMs);
  resume(c, sound, time);
  c.diagnosticState = {
    ...rtcDiagnostics(row, stats, time),
    rtcMutedOutputMs: mutedDuration(c, sound, time),
  };
  output(c, active && !c.stopped && c.audio?.paused === false, time);
  diagnostic(c, false, time);
}
function sampleOutput(c: RtcContext, row: RTCInboundRtpStreamStats, time: number): void {
  const counts = c.counts;
  if (!counts) return;
  const discarded = counts.discarded;
  counts.sample(row, time, c.audio?.paused !== false);
  if (counts.discarded !== discarded && (discarded === 0 || time - c.diagnosticAt >= 1000))
    receipt(c);
}
function mutedDuration(c: RtcContext, sound: boolean, time: number): number {
  if (sound && c.stopped && !c.speaking) c.mutedSoundSince ??= time;
  else c.mutedSoundSince = undefined;
  return c.mutedSoundSince === undefined ? 0 : time - c.mutedSoundSince;
}
/** A gap before speech end cannot release an interrupted stream. */
export function resume(c: RtcContext, sound: boolean, time: number): void {
  if (!c.stopped || c.speaking) return;
  if (!sound) {
    c.quietSince ??= time;
    if (time - c.quietSince >= c.silenceMs) c.resumeArmed = true;
  } else if (c.resumeArmed) {
    c.release();
  } else c.quietSince = undefined;
}
function rtcDiagnostics(row: RTCInboundRtpStreamStats, stats: RTCStatsReport, time: number) {
  const codec = stats.get(row.codecId ?? '') as { mimeType?: string } | undefined;
  return {
    time,
    ...(codec?.mimeType ? { rtcCodec: codec.mimeType } : {}),
    ...(row.jitter !== undefined ? { rtcJitterMs: row.jitter * 1000 } : {}),
    ...(row.concealedSamples !== undefined ? { rtcConcealedSamples: row.concealedSamples } : {}),
    ...(row.concealmentEvents !== undefined ? { rtcConcealmentEvents: row.concealmentEvents } : {}),
    ...(row.packetsLost !== undefined ? { rtcPacketsLost: Math.max(0, row.packetsLost) } : {}),
  };
}

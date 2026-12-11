import { reportWebrtc } from './report-webrtc';
import { idleDefaults, reportDefaults } from '@ovh/core';
import type { Event, RuntimeConfig } from '@ovh/core/contracts';
import { reportCosts } from './report-costs';
import type { ReportRate } from './report-costs';
import { eventData, speechCorrelatedStops } from './report-data';
import { ReportChecks } from './report-checks';

export function sessionReport(
  events: Event[],
  profile: RuntimeConfig['profile'],
  context: { asOf?: string; metadataRate?: ReportRate } = {},
) {
  const last = events.at(-1);
  const asOf = context.asOf ?? last?.time ?? new Date(0).toISOString();
  if (!Number.isFinite(Date.parse(asOf))) throw new Error('Invalid report time');
  if (last && Date.parse(asOf) < Date.parse(last.time))
    throw new Error('Report time precedes the last event');
  const thresholds = { ...reportDefaults, ...profile.report };
  const checks = new ReportChecks(thresholds, {
    closeAfterSeconds: profile.idle?.closeAfterSeconds ?? idleDefaults.closeAfterSeconds,
    idleEnabled: profile.idle?.policy !== 'active',
  });
  const correlatedStops = speechCorrelatedStops(events);
  for (const event of events) checks.event(event, correlatedStops.has(event.seq));
  const tail = checks.finish(last, asOf);
  return {
    sessionId: events[0]?.sessionId ?? null,
    status: checks.findings.length ? 'FAIL' : 'PASS',
    thresholds,
    webrtc: reportWebrtc(events, thresholds),
    tail,
    findings: checks.findings,
    costs: reportCosts(events, profile.report, context.metadataRate),
    evidence: {
      microphone: events.some((e) => e.type === 'microphone.state'),
      mediaOutput: events.some((e) => e.type === 'playback.media_output'),
      closeReason: events.some((e) => e.type === 'provider.close_requested'),
      webrtcStats: events.some((e) => e.type === 'playback.webrtc_stats'),
      note: 'Missing observations are unknown. Legacy silence uses transcript/VAD timing, not acoustic proof. PASS means no detected violations in the retained log and applicable tail checks.',
    },
    timeline: events.map((e) => ({
      seq: e.seq,
      time: e.time,
      refs: e.refs,
      type: e.type,
      clientGen: e.clientGen,
      providerGen: e.providerGen,
      observations: Object.fromEntries(
        Object.entries(eventData(e)).filter(([key]) =>
          [
            'role',
            'reason',
            'state',
            'latencyMs',
            'queueSamples',
            'sampleRate',
            'backlogFaults',
            'playing',
            'microphoneState',
            'microphoneReason',
            'rttMs',
            'jitterBufferMs',
            'jitterBufferTargetMs',
            'packetLossRatio',
            'jitterMs',
            'receiveBitrate',
            'sendBitrate',
            'erlDb',
            'erleDb',
            'iceConnectedMs',
            'intervalMs',
            'concealmentRatio',
            'firstAudioMs',
            'opus',
            'fec',
            'red',
            'transportCc',
            'seconds',
            'usdPerMinute',
          ].includes(key),
        ),
      ),
    })),
  };
}
export type SessionReport = ReturnType<typeof sessionReport>;

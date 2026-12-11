import { gptLiveCapabilities } from '@ovh/live';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';
import { clock } from '../platform/runtime';
import { readReportLog } from '../platform/report-log';
import { sessionReport } from '../ingress/report';
import type { SessionReport } from '../ingress/report';

export function report(options: LaunchOptions, sessionId?: string, asOf?: string): SessionReport {
  const loaded = configuration(options);
  const events = readReportLog(loaded.statePath, loaded.cwd, sessionId);
  const profile = loaded.config.values.profile;
  const knownRate =
    (profile.live?.adapter ?? profile.adapter) === 'gpt-live' && profile.model === 'gpt-live-1.1'
      ? gptLiveCapabilities.idleCapabilities?.activeBilling.perMinute
      : null;
  return sessionReport(events, profile, {
    asOf: asOf ?? clock.now(),
    ...(knownRate !== null && knownRate !== undefined
      ? { metadataRate: { model: profile.model!, usdPerMinute: knownRate } }
      : {}),
  });
}
export function formatReport(result: SessionReport): string {
  return [
    `Session ${result.sessionId}: ${result.status}`,
    ...result.findings.map((f) => `FAIL ${f.check} at #${f.seq}: ${f.detail}`),
    `Costs (USD): live estimate ${result.costs.liveEstimatedUsd ?? 'unknown'}, summary ${result.costs.summaryUsd}`,
    `${result.costs.providerSeconds} provider seconds`,
    result.costs.note,
    `Rate assumptions: ${JSON.stringify(result.costs.rateAssumptions)}`,
    `Log tail: ${JSON.stringify(result.tail)}`,
    `Evidence: ${JSON.stringify(result.evidence)}`,
    `Thresholds: ${JSON.stringify(result.thresholds)}`,
    'Timeline:',
    ...result.timeline.map(
      (e) =>
        `${e.time} #${e.seq} client=${e.clientGen} provider=${e.providerGen} ${e.type} refs=${e.refs.join(',')} ${JSON.stringify(e.observations)}`,
    ),
  ].join('\n');
}

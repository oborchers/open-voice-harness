import type { LiveAdapterDescriptor, RuntimeConfig } from '@ovh/core/contracts';
import { gptModelPrice } from '@ovh/live';
import { liveRegistry } from './live-registry';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';
import { clock } from '../platform/runtime';
import { exportHearingCapture } from '../platform/hearing-capture';
import { readReportLog } from '../platform/report-log';
import { sessionReport } from '../ingress/report';
import type { SessionReport } from '../ingress/report';

export function report(options: LaunchOptions, sessionId?: string, asOf?: string): SessionReport {
  const loaded = configuration(options);
  const events = readReportLog(loaded.statePath, loaded.cwd, sessionId);
  const profile = loaded.config.values.profile;
  const registry = liveRegistry();
  const adapter = profile.live.adapter;
  const descriptor = registry.definitions.find(
    (item) => item.descriptor.id === adapter,
  )?.descriptor;
  registry.close();
  const metadataRate = assumedReportRate(profile, descriptor);
  return sessionReport(events, profile, {
    asOf: asOf ?? clock.now(),
    ...(metadataRate ? { metadataRate } : {}),
  });
}
function assumedReportRate(profile: RuntimeConfig['profile'], descriptor?: LiveAdapterDescriptor) {
  const adapter = profile.live.adapter;
  const listedModel = descriptor?.settings.find(({ key }) => key === 'model')?.default;
  const model = (adapter ? profile.live.adapters?.[adapter]?.model : undefined) ?? listedModel;
  const knownRate =
    adapter === 'gpt-live'
      ? gptModelPrice(typeof model === 'string' ? model : undefined)?.activeUsdPerMinute
      : model === listedModel
        ? descriptor?.usage.pricing?.rates['activeUsdPerMinute']
        : undefined;
  return typeof model === 'string' && knownRate !== undefined
    ? { model, usdPerMinute: knownRate }
    : undefined;
}

export function exportReportAudio(
  options: LaunchOptions,
  result: SessionReport,
  directory: string,
): void {
  if (!result.sessionId) throw new Error('No session in report');
  const { home } = configuration(options);
  exportHearingCapture(home, result.sessionId, directory, result);
}
export function formatReport(result: SessionReport): string {
  return [
    `Session ${result.sessionId}: ${result.status}`,
    ...result.findings.map((f) => `FAIL ${f.check} at #${f.seq}: ${f.detail}`),
    ...result.information.map((f) => `INFO ${f.check} at #${f.seq}: ${f.detail}`),
    `Costs (USD): live estimate ${result.costs.liveEstimatedUsd ?? 'unknown'}, summary ${result.costs.summaryUsd}`,
    `${result.costs.providerSeconds} provider seconds`,
    ...result.builtinTasks.map(
      (task) =>
        `Builtin task ${task.taskId} (${String(task.state)}): ${JSON.stringify(task.usage)}`,
    ),
    result.costs.note,
    `Rate assumptions: ${JSON.stringify(result.costs.rateAssumptions)}`,
    `Context: ${JSON.stringify(result.context)}`,
    ...(result.call ? [`Call: ${JSON.stringify(result.call)}`] : []),
    'Call startup:',
    result.callStartup.note,
    ...result.callStartup.phases.map((phase) => JSON.stringify(phase)),
    `Tool failures: ${JSON.stringify(result.toolFailures)}`,
    `Transport renewals: ${JSON.stringify(result.transportRenewals)}`,
    `Log tail: ${JSON.stringify(result.tail)}`,
    `Evidence: ${JSON.stringify(result.evidence)}`,
    `Thresholds: ${JSON.stringify(result.thresholds)}`,
    `WebRTC: ${result.webrtc.status} (${result.webrtc.samples} intervals)`,
    `WebRTC output samples: ${result.webrtc.output ? JSON.stringify(result.webrtc.output) : 'unknown'}`,
    `References: ${result.webrtc.referenceNote} ${JSON.stringify(result.webrtc.references)}`,
    ...Object.entries(result.webrtc.metrics).map(
      ([field, m]) =>
        `${field}: ${m.status} min=${m.min ?? 'unknown'} mean=${m.mean ?? 'unknown'} max=${m.max ?? 'unknown'} n=${m.samples}`,
    ),
    `First responses (detected speech end to received output): ${JSON.stringify(result.webrtc.firstResponses)}`,
    `Negotiated audio: ${JSON.stringify(result.webrtc.negotiation)}`,
    result.webrtc.note,
    ...result.webrtc.outliers.map(
      (o) =>
        `${o.time} #${o.seq} WebRTC ${o.status} ${o.metric}=${o.value} client=${o.clientGen} provider=${o.providerGen}`,
    ),
    `Agent activity: ${JSON.stringify(result.agentActivity)}`,
    'Timeline:',
    ...result.timeline.map(
      (e) =>
        `${e.time} #${e.seq} client=${e.clientGen} provider=${e.providerGen} ${e.type} refs=${e.refs.join(',')} ${JSON.stringify(e.observations)}`,
    ),
  ].join('\n');
}

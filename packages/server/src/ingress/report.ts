import { reportContext } from './report-context';
import { interruptionReport } from './report-interruptions';
import { slowFirstResponses } from './report-timings';
import { reportWebrtc } from './report-webrtc';
import { reportStartup } from './report-startup';
import { idleDefaults, reportDefaults, parseAgentActivity } from '@ovh/core';
import type { Event, RuntimeConfig } from '@ovh/core/contracts';
import { reportBuiltin } from './report-builtin';
import { reportCosts } from './report-costs';
import type { ReportRate } from './report-costs';
import { reportTimeline, interruptedOutput, eventData } from './report-data';
import { ReportChecks } from './report-checks';
import {
  reportFailures,
  reportRejectedInput,
  reportToolFailures,
  reportToolInformation,
} from './report-failures';

const probe = (event: Event) =>
  event.type === 'mcp.observation' && eventData(event)['origin'] === 'probe';

export function sessionReport(
  logged: Event[],
  profile: RuntimeConfig['profile'],
  context: { asOf?: string; metadataRate?: ReportRate } = {},
) {
  // A settings status check is no part of the call: it stays in the timeline only.
  const events = logged.filter((event) => !probe(event));
  const last = events.at(-1);
  const asOf = context.asOf ?? last?.time ?? new Date(0).toISOString();
  if (!Number.isFinite(Date.parse(asOf))) throw new Error('Invalid report time');
  if (last && Date.parse(asOf) < Date.parse(last.time))
    throw new Error('Report time precedes the last event');
  const thresholds = { ...reportDefaults, ...profile.report };
  const checks = new ReportChecks(thresholds, {
    closeAfterSeconds: profile.idle?.closeAfterSeconds ?? idleDefaults.closeAfterSeconds,
    idleEnabled: idleEnabled(profile),
  });
  for (const event of events) checks.event(event);
  checks.findings.push(...reportFailures(events));
  checks.findings.push(...interruptedOutput(events));
  const interruptions = interruptionReport(events, thresholds.rtcMutedOutputSeconds);
  checks.findings.push(...interruptions.findings);
  const tail = checks.finish(last, asOf);
  const webrtc = reportWebrtc(events, thresholds);
  checks.findings.push(...slowFirstResponses(webrtc.firstResponses, thresholds.firstWordMs));
  return {
    sessionId: logged[0]?.sessionId ?? null,
    status: checks.findings.length ? 'FAIL' : 'PASS',
    thresholds,
    webrtc,
    callStartup: reportStartup(events),
    call: reportCall(events, asOf),
    tail,
    findings: checks.findings,
    information: [
      ...interruptions.information,
      ...reportToolInformation(events),
      ...reportRejectedInput(events),
    ],
    context: reportContext(events),
    toolFailures: reportToolFailures(events),
    transportRenewals: events
      .filter((event) => event.type === 'live.transportRenewed')
      .map((event) => ({ seq: event.seq, time: event.time, ...eventData(event) })),
    builtinTasks: reportBuiltin(events),
    costs: reportCosts(events, profile.report, context.metadataRate),
    evidence: {
      microphone: events.some((e) => e.type === 'microphone.state'),
      mediaOutput: events.some((e) => e.type === 'playback.media_output'),
      closeReason: events.some((e) => e.type === 'provider.close_requested'),
      webrtcStats: events.some((e) => e.type === 'playback.webrtc_stats'),
      mcp: 'MCP states are cached. Only connecting, catalog_requested and dispatch_started record new operations. Dispatch started is not remote delivery proof. Missing observations cannot establish connectivity or an exact loss time.',
      note: 'Missing observations are unknown. PASS means no detected violations in the retained log and applicable tail checks.',
    },
    agentActivity: reportAgentActivity(events),
    timeline: reportTimeline(logged),
  };
}
export type SessionReport = ReturnType<typeof sessionReport>;

function reportCall(events: Event[], asOf: string) {
  let start: Event | undefined;
  let client: Event | undefined;
  let end: Event | undefined;
  for (const event of events) {
    if (event.type === 'call.started') {
      start = client = event;
      end = undefined;
    } else if (start && !end) {
      if (event.type === 'call.client') client = event;
      else if (['voice.finished', 'server.stopped', 'server.started'].includes(event.type))
        end = event;
    }
  }
  if (!start) return null;
  const userAgent = eventData(client ?? start)['userAgent'];
  const previous = eventData(start)['priorDurationMs'];
  return {
    active: !end,
    startedAt: start.time,
    durationMs:
      (typeof previous === 'number' ? previous : 0) +
      Math.max(0, Date.parse(end?.time ?? asOf) - Date.parse(start.time)),
    userAgent: typeof userAgent === 'string' && userAgent ? userAgent : null,
  };
}

function idleEnabled(profile: RuntimeConfig['profile']): boolean {
  return (profile.idle?.policy ?? idleDefaults.policy) !== 'active';
}

function reportAgentActivity(events: Event[]) {
  const tasks = new Map<
    string,
    { taskId: string; state: string; activity: import('@ovh/core/contracts').AgentActivity }
  >();
  for (const event of events) {
    if (event.type !== 'record.changed') continue;
    const record = event.data as { id?: string; state?: string; data?: { activity?: unknown } };
    if (!record?.id?.startsWith('task_') || !record.data?.activity) continue;
    const activity = parseAgentActivity(record.data.activity);
    tasks.set(record.id, { taskId: record.id, state: record.state ?? 'unknown', activity });
  }
  return [...tasks.values()];
}

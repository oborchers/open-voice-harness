import type { Event } from '@ovh/core/contracts';
export function eventData(event: Event): { [key: string]: unknown } {
  const data = event.data;
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

const timelineFields = new Set([
  'category',
  'count',
  'errorClass',
  'location',
  'callId',
  'interruptionId',
  'responseId',
  'providerEventId',
  'eventType',
  'delegationId',
  'providerTiming',
  'pendingWork',
  'eventId',
  'transportResult',
  'providerAcceptance',
  'instruction',
  'bytes',
  'accepted',
  'phase',
  'attemptId',
  'messageId',
  'attempts',
  'active',
  'ready',
  'role',
  'reason',
  'closeCode',
  'failure',
  'droppedInputMs',
  'state',
  'latencyMs',
  'details',
  'queueSamples',
  'sampleRate',
  'renderDelayMs',
  'playing',
  'speaking',
  'speechEvidence',
  'rtcMutedOutputMs',
  'ducking',
  'duckProbability',
  'duckingDevices',
  'duckingAllowed',
  'duckingDeviceReason',
  'microphoneState',
  'microphoneReason',
  'intervention',
  'reception',
  'tools',
  'added',
  'removed',
  'status',
  'instructionsHash',
  'backendInstructionsHash',
  'echoCancellation',
  'noiseSuppression',
  'autoGainControl',
  'deviceChangeReason',
  'previousDevice',
  'nextDevice',
  'rttMs',
  'jitterBufferRequestedMs',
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
  'remainingSeconds',
  'tokens',
  'reporting',
  'estimate',
  'estimatedUsd',
  'final',
  'contextUsageRatio',
  'adapter',
  'priceVersion',
  'usageUnit',
  'usdPerMinute',
  'model',
  'modalities',
  'transport',
  'providerType',
  'providerStatus',
  'code',
  'message',
  'error',
  'stderr',
  'stack',
  'exitCode',
  'signal',
  'pid',
  'durationMs',
  'userAgent',
  'status',
  'path',
  'method',
  'tokenId',
  'tokenDigest',
  'truncated',
  'eventSeq',
  'part',
  'profile',
  'version',
  'fields',
]);

const mcpFields = new Set([
  'server',
  'previousState',
  'delivery',
  'callId',
  'origin',
  'method',
  'traceId',
  'spanId',
  'httpMethod',
  'rpcMethod',
  'sessionIdHash',
  'responseExcerpt',
]);

export function reportTimeline(events: Event[]) {
  return events.map((e) => ({
    seq: e.seq,
    time: e.time,
    refs: e.refs,
    type: e.type,
    clientGen: e.clientGen,
    providerGen: e.providerGen,
    observations: Object.fromEntries(
      Object.entries(eventData(e)).filter(
        ([key]) =>
          timelineFields.has(key) ||
          (e.type === 'mcp.observation' && mcpFields.has(key)) ||
          // The page clock, which the reception marks use. The event's own time is the server's.
          (e.type === 'playback.diagnostic' && key === 'time'),
      ),
    ),
  }));
}

/** Each restart is reported, including multiple tails after the same interruption. */
export function interruptedOutput(events: Event[]) {
  const findings: { check: string; seq: number; detail: string }[] = [];
  let speech: Event | undefined;
  let clear: Event | undefined;
  for (const e of events) {
    if (
      [
        'connection.client',
        'connection.provider',
        'provider.close_requested',
        'live.closed',
      ].includes(e.type)
    ) {
      speech = clear = undefined;
    }
    const d = eventData(e);
    if (e.type === 'playback.activity') {
      speech = d['speaking'] === true ? e : undefined;
      clear = undefined;
    }
    if (e.type === 'playback.clear' && d['reason'] === 'speech') clear = e;
    if (e.type !== 'playback.media_output' || d['playing'] !== true || !speech || !clear) continue;
    if (
      e.clientGen !== speech.clientGen ||
      e.providerGen !== speech.providerGen ||
      e.clientGen !== clear.clientGen ||
      e.providerGen !== clear.providerGen
    )
      continue;
    findings.push({
      check: 'output_during_interruption',
      seq: e.seq,
      detail: `Output after interruption while user speaks at ${e.time}, ${Date.parse(e.time) - Date.parse(clear.time)} ms after clear at ${clear.time} (speech at ${speech.time}).`,
    });
  }
  return findings;
}

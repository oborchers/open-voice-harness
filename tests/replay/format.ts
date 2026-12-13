import type { Event } from '@ovh/core/contracts';

export const scenarios = [
  'restart',
  'playback-idle',
  'interruption',
  'hosted-search',
  'parrot-interruption',
  'repeated-result',
  'start-quiet',
] as const;
export type Scenario = (typeof scenarios)[number];
type Scalar = number | boolean | string;
interface ReplayEvent {
  seq: number;
  at: number;
  type: string;
  clientGen: number;
  providerGen: number;
  data: Record<string, Scalar>;
}
export interface Replay {
  version: 1;
  scenario: Scenario;
  source: { date: string; fromSeq: number; toSeq: number };
  events: ReplayEvent[];
}
const types: Record<Scenario, readonly string[]> = {
  'start-quiet': ['live.ready', 'live.closed', 'record.changed'],
  restart: ['live.transcript', 'live.closed', 'live.ready'],
  'playback-idle': ['playback.received', 'playback.diagnostic', 'live.ready'],
  interruption: [
    'playback.activity',
    'playback.clear',
    'playback.media_output',
    'playback.diagnostic',
    'live.transcript',
    'provider.close_requested',
    'live.closed',
  ],
  'hosted-search': ['live.hostedToolResult', 'live.paused', 'idle.standby', 'idle.closed'],
  'parrot-interruption': ['playback.clear', 'playback.activity', 'live.transcript', 'live.closed'],
  'repeated-result': ['record.changed', 'playback.clear', 'playback.activity', 'live.transcript'],
};
const numbers = [
  'playbackEpoch',
  'samples',
  'segment',
  'position',
  'sampleRate',
  'queueSamples',
  'targetMs',
  'renderDelayMs',
  'underruns',
  'probability',
  'rtcMutedOutputMs',
  'messageIndex',
  'attemptIndex',
];
const booleans = ['speaking', 'playing', 'ducking', 'accepted'];
const enums: Record<string, readonly string[]> = {
  role: ['user', 'assistant'],
  reason: ['speech', 'manual', 'device', 'user_ended', 'idle_policy', 'close_requested'],
  observation: ['observed'],
  name: ['web_search'],
  state: ['pending', 'interrupted', 'uncertain', 'heard', 'context_accepted'],
};
/** Closed field and value allowlists. No arbitrary strings, paths, IDs or nested payloads survive. */
function neutralData(value: unknown): Record<string, Scalar> {
  const data =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const result: Record<string, Scalar> = {};
  for (const key of numbers)
    if (typeof data[key] === 'number' && Number.isFinite(data[key]) && data[key] >= 0)
      result[key] = data[key];
  for (const key of booleans) if (typeof data[key] === 'boolean') result[key] = data[key];
  for (const [key, values] of Object.entries(enums))
    if (typeof data[key] === 'string' && values.includes(data[key])) result[key] = data[key];
  if (typeof data['text'] === 'string') result['text'] = '[redacted]';
  return result;
}
export function capture(
  events: Event[],
  scenario: Scenario,
  fromSeq: number,
  toSeq: number,
): Replay {
  const selected = events.filter((e) => e.seq >= fromSeq && e.seq <= toSeq);
  if (!selected.length) throw new Error('Empty event range');
  const origin = Date.parse(selected[0]!.time);
  const messages = new Map<string, number>();
  const attempts = new Map<string, number>();
  const index = (map: Map<string, number>, key: string) => {
    if (!map.has(key)) map.set(key, map.size);
    return map.get(key)!;
  };
  return parseReplay({
    version: 1,
    scenario,
    source: { date: selected[0]!.time.slice(0, 10), fromSeq, toSeq },
    events: selected
      .filter(
        (e) =>
          types[scenario].includes(e.type) &&
          (e.type !== 'record.changed' ||
            (typeof e.data === 'object' &&
              e.data !== null &&
              !Array.isArray(e.data) &&
              typeof e.data['id'] === 'string' &&
              e.data['id'].startsWith('att_'))) &&
          (e.type !== 'playback.diagnostic' ||
            Object.keys(neutralData(e.data)).some(
              (key) => key === 'queueSamples' || key === 'rtcMutedOutputMs',
            )),
      )
      .map((e) => ({
        seq: e.seq,
        at: Date.parse(e.time) - origin,
        type: e.type,
        clientGen: e.clientGen,
        providerGen: e.providerGen,
        data:
          e.type === 'record.changed'
            ? attemptData(e.data, messages, attempts, index)
            : neutralData(e.data),
      })),
  });
}
function attemptData(
  value: Event['data'],
  messages: Map<string, number>,
  attempts: Map<string, number>,
  index: (map: Map<string, number>, key: string) => number,
): Record<string, Scalar> {
  const record = value as {
    id: string;
    state: string;
    data: { messageId: string; accepted?: boolean };
  };
  return neutralData({
    state: record.state,
    accepted: record.data.accepted,
    messageIndex: index(messages, record.data.messageId),
    attemptIndex: index(attempts, record.id),
  });
}
function integer(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
/** Reject edited recordings that reintroduce private strings or unsupported event shapes. */
export function parseReplay(value: unknown): Replay {
  const r = value as Replay;
  if (
    !r ||
    r.version !== 1 ||
    !scenarios.includes(r.scenario) ||
    !r.source ||
    !/^\d{4}-\d{2}-\d{2}$/.test(r.source.date) ||
    !integer(r.source.fromSeq) ||
    !integer(r.source.toSeq) ||
    r.source.toSeq < r.source.fromSeq ||
    !Array.isArray(r.events) ||
    !r.events.length
  )
    throw new Error('Invalid replay header');
  let seq = r.source.fromSeq - 1;
  let at = 0;
  for (const e of r.events) {
    if (
      !integer(e.seq) ||
      e.seq <= seq ||
      e.seq > r.source.toSeq ||
      !integer(e.at) ||
      e.at < at ||
      !integer(e.clientGen) ||
      !integer(e.providerGen) ||
      !types[r.scenario].includes(e.type) ||
      !e.data ||
      JSON.stringify(e.data) !== JSON.stringify(neutralData(e.data))
    )
      throw new Error('Invalid or non-neutral replay event');
    seq = e.seq;
    at = e.at;
  }
  // Round-trip exact structure also excludes unrecognised metadata and source paths.
  const clean: Replay = {
    version: 1,
    scenario: r.scenario,
    source: { date: r.source.date, fromSeq: r.source.fromSeq, toSeq: r.source.toSeq },
    events: r.events.map((e) => ({
      seq: e.seq,
      at: e.at,
      type: e.type,
      clientGen: e.clientGen,
      providerGen: e.providerGen,
      data: e.data,
    })),
  };
  if (JSON.stringify(value) !== JSON.stringify(clean)) throw new Error('Unexpected replay fields');
  return clean;
}

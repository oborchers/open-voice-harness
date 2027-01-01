import { conversationId } from '@ovh/core';
import type { CallStartMark, Event, Record as StateRecord, SessionId } from '@ovh/core/contracts';
import { summary } from './trace';
import { fields, stage, type Fields, type Stage, type StageStatus } from './trace-stage';

/** One voice call as stored for its duration. */
interface CallRow {
  id: string;
  sessionId: SessionId;
  startedMs: number;
  seenMs: number;
  durationMs: number;
  open: boolean;
  endMissing?: boolean;
  nextStartedMs?: number;
}

/** What a call trace reads. */
export interface CallSource {
  voiceCall(id: string): CallRow | undefined;
  recentVoiceCalls(limit: number): CallRow[];
  eventsBetween(
    session: SessionId,
    types: readonly string[],
    span: { from: string; to: string },
  ): Event[];
  record(id: string): StateRecord | undefined;
}

/** Times from the tap to a step of the start, on the clock of the device alone. */
export interface Startup {
  microphoneOpenedMs?: number;
  devicePreparedMs?: number;
  providerReadyMs?: number;
}

interface Occurrence {
  time: string;
  what: string;
  detail?: string;
  count: number;
}

interface CallWork {
  id: string;
  name: string;
  state: string;
  time: string;
  taskId?: string;
}

/** One voice call without any of its texts. */
export interface CallTrace {
  id: string;
  conversationId: string;
  startedAt: string;
  durationMs: number;
  /** Nothing stored says when a part of the call ended. */
  durationIsMinimum: boolean;
  provider: string | null;
  running: boolean;
  startup: Startup;
  lastProof: Stage | null;
  firstMissing: Stage | null;
  stages: Stage[];
  occurrences: Occurrence[];
  work: CallWork[];
  notes: string[];
}

/** Events that arrive shortly after a call ended still belong to it. */
const trailingMs = 60_000;

const types = [
  'call.started',
  'call.client',
  'call.start_failed',
  'playback.call_start',
  'playback.activity',
  'playback.media_output',
  'microphone.state',
  'browser.microphone',
  'provider.opened',
  'provider.close_requested',
  'provider.retry',
  'live.ready',
  'live.closed',
  'live.rtc.disconnected',
  'live.error',
  'live.userActivity',
  'live.transcript',
  'live.outputActivity',
  'runtime.failure',
  'audio.client_away',
  'voice.finished',
  'conversation.reply_failed',
  'tool.requested',
];

export function traceCall(source: CallSource, id: string): CallTrace | undefined {
  const row = source.voiceCall(id);
  return row && assemble(source, row);
}

export function recentCallTraces(source: CallSource, limit = 20): CallTrace[] {
  return source.recentVoiceCalls(limit).map((row) => assemble(source, row));
}

function assemble(source: CallSource, row: CallRow): CallTrace {
  const events = callEvents(source, row);
  const marks = startMarks(events);
  const stages = callStages(row, events, marks);
  const opened = events.find(({ type }) => type === 'provider.opened');
  const { adapter, model } = fields(opened?.data);
  const notes = [
    ...(events.length
      ? []
      : ['No events are stored for this call. Events are deleted after 30 days.']),
    ...(row.endMissing
      ? ['An end of this call was not observed, so its length is a minimum.']
      : []),
  ];
  return {
    id: row.id,
    conversationId: conversationId(row.sessionId),
    startedAt: new Date(row.startedMs).toISOString(),
    durationMs: row.durationMs,
    durationIsMinimum: row.endMissing === true,
    provider: typeof (adapter ?? model) === 'string' ? String(adapter ?? model) : null,
    running: row.open,
    startup: startup(marks),
    ...summary(stages),
    stages,
    occurrences: occurrences(events),
    work: work(source, events),
    notes,
  };
}

function callEvents(source: CallSource, row: CallRow): Event[] {
  const ended = row.open ? Number.MAX_SAFE_INTEGER : row.seenMs + trailingMs;
  const to = Math.min(row.nextStartedMs ?? Number.MAX_SAFE_INTEGER, ended);
  const span = {
    from: new Date(row.startedMs).toISOString(),
    to: to === Number.MAX_SAFE_INTEGER ? '9999' : new Date(to).toISOString(),
  };
  return source.eventsBetween(row.sessionId, types, span);
}

type Marks = Map<CallStartMark['phase'], { time: string; sinceClickMs: number }>;

/** The first mark of each phase: a reload later in the call measures another start. */
function startMarks(events: readonly Event[]): Marks {
  const marks: Marks = new Map();
  for (const event of events) {
    if (event.type !== 'playback.call_start') continue;
    const { phase, atMs, sinceClickMs } = fields(event.data)['mark'] as CallStartMark;
    if (!marks.has(phase)) marks.set(phase, { time: new Date(atMs).toISOString(), sinceClickMs });
  }
  return marks;
}

function startup(marks: Marks): Startup {
  const microphone = marks.get('microphone_opened');
  const device = marks.get('device_prepared');
  const ready = marks.get('provider_ready');
  return {
    ...(microphone ? { microphoneOpenedMs: microphone.sinceClickMs } : {}),
    ...(device ? { devicePreparedMs: device.sinceClickMs } : {}),
    ...(ready ? { providerReadyMs: ready.sinceClickMs } : {}),
  };
}

const is = (type: string, key?: string, value?: unknown) => (event: Event) =>
  event.type === type && (key === undefined || fields(event.data)[key] === value);

function callStages(row: CallRow, events: Event[], marks: Marks): Stage[] {
  const missing: StageStatus = row.open ? 'open' : 'no evidence';
  const failure = word(events.find(is('call.start_failed')), 'reason') ?? '';
  const code = word(events.find(is('live.error')), 'code');
  const proven = (
    [key, label]: readonly [string, string],
    time: string | undefined,
    failed?: string,
  ) =>
    time
      ? stage(key, label, 'confirmed', { time })
      : stage(key, label, failed ? 'failed' : missing, failed ? { detail: failed } : {});
  const speech = firstSpeech(events);
  // Without a sign of the caller, a greeting is no answer.
  const after = speech ? events.filter((event) => event.seq > speech.seq) : [];
  const sinceTap = (phase: CallStartMark['phase']) => {
    const mark = marks.get(phase);
    return mark ? `${seconds(mark.sinceClickMs)} after the tap` : undefined;
  };
  const microphone =
    marks.get('microphone_opened')?.time ??
    events.find(is('microphone.state', 'state', 'on'))?.time;
  return [
    stage('callStarted', 'call started', 'confirmed', {
      time: new Date(row.startedMs).toISOString(),
    }),
    withDetail(
      proven(
        ['microphone', 'microphone opened'],
        microphone,
        failure.startsWith('microphone') ? failure.replaceAll('_', ' ') : undefined,
      ),
      sinceTap('microphone_opened'),
    ),
    withDetail(
      proven(
        ['device', 'audio device prepared'],
        marks.get('device_prepared')?.time,
        failure === 'audio_start_failed' ? 'audio start failed' : undefined,
      ),
      sinceTap('device_prepared'),
    ),
    withDetail(
      proven(['ready', 'provider ready'], events.find(is('live.ready'))?.time, code),
      sinceTap('provider_ready'),
    ),
    proven(['speech', 'caller speech observed'], speech?.time),
    // Nothing ties output to what the caller said, so this claims only the order.
    proven(
      ['answer', 'model output after caller speech'],
      after.find(isAnswer)?.time,
      speech && code,
    ),
    proven(['sound', 'model sound played on the device'], after.find(isSound)?.time),
  ];
}

function word(event: Event | undefined, key: string): string | undefined {
  const value = fields(event?.data)[key];
  return typeof value === 'string' ? value : undefined;
}

const withDetail = (entry: Stage, detail: string | undefined): Stage =>
  detail && entry.status === 'confirmed' ? { ...entry, detail } : entry;

/** The speech detector reports speech before its transcript arrives, so it goes first. */
function firstSpeech(events: readonly Event[]): Event | undefined {
  return (
    events.find(
      (event) =>
        is('playback.activity', 'speaking', true)(event) || event.type === 'live.userActivity',
    ) ?? events.find(is('live.transcript', 'role', 'user'))
  );
}

const isAnswer = (event: Event) =>
  event.type === 'live.outputActivity' || is('live.transcript', 'role', 'assistant')(event);
const isSound = is('playback.media_output', 'playing', true);

type Told = readonly [what: string, ...facts: string[]];

const described: { [type: string]: (data: Fields) => Told | undefined } = {
  'call.client': () => ['browser came back'],
  'call.start_failed': () => ['browser gave up the start', 'reason'],
  'provider.opened': () => ['provider connection opened', 'adapter', 'model'],
  'live.ready': () => ['provider ready'],
  'provider.close_requested': () => ['provider connection closed', 'reason'],
  'live.closed': () => ['provider closed the connection', 'reason'],
  'live.rtc.disconnected': () => ['media connection lost'],
  'live.error': () => ['model error', 'code', 'providerType'],
  'runtime.failure': () => ['runtime failure', 'location', 'errorClass'],
  'provider.retry': () => ['provider retry', 'error'],
  'audio.client_away': () => ['browser connection lost', 'error'],
  'conversation.reply_failed': () => ['typed reply failed', 'errorClass', 'step'],
  'voice.finished': () => ['call ended', 'error'],
  'microphone.state': (data) =>
    data['state'] === 'on' ? ['microphone on'] : ['microphone off or paused', 'reason'],
  'browser.microphone': (data) =>
    data['trackState'] === 'ended' || data['muted'] === true
      ? [data['trackState'] === 'ended' ? 'microphone track ended' : 'microphone muted by device']
      : undefined,
};

/** What happened to the call, in order. Only fixed words and codes, never a message. */
function occurrences(events: readonly Event[]): Occurrence[] {
  const found: Occurrence[] = [];
  const firstSound = events.find(isSound);
  for (const event of events) {
    const data = fields(event.data);
    const told: Told | undefined =
      event === firstSound ? ['first model sound on the device'] : described[event.type]?.(data);
    if (!told) continue;
    const [what, ...keys] = told;
    const detail = keys
      .map((key) => data[key])
      .filter((value) => typeof value === 'string')
      .join(' ');
    const last = found.at(-1);
    if (last && last.what === what && (last.detail ?? '') === detail) last.count++;
    else found.push({ time: event.time, what, ...(detail ? { detail } : {}), count: 1 });
  }
  return found;
}

/**
 * The tool calls that the voice model asked for, without the ones that only look up. Typed
 * messages and agents that work on in the background have their own scope.
 */
function work(source: CallSource, events: readonly Event[]): CallWork[] {
  return events.filter(is('tool.requested')).flatMap((event) => {
    const { id, name } = fields(event.data);
    if (['status', 'conversation_updates', 'recall'].includes(String(name))) return [];
    const record = source.record(String(id));
    const data = fields(record?.data);
    if (!record || !String(data['scope']).startsWith('live:')) return [];
    const task = submitted(data);
    return [
      {
        id: record.id,
        name: String(name),
        state: record.state,
        time: event.time,
        ...(task ? { taskId: task } : {}),
      },
    ];
  });
}

function submitted(data: Fields): string | undefined {
  if (data['name'] !== 'agent_submit') return;
  try {
    const { result } = JSON.parse(String(fields(data['result'])['text'])) as {
      result?: { taskId?: unknown };
    };
    return typeof result?.taskId === 'string' ? result.taskId : undefined;
  } catch {
    return;
  }
}

export const seconds = (milliseconds: number) => `${(milliseconds / 1000).toFixed(1)} s`;

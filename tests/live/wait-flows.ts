/**
 * What a Gemini call does while something waits: a notice behind a noise that is no speech, and
 * the progress of a tool that takes long. Both record a timeline and judge it.
 */
import type { LiveEvent } from '@ovh/core/contracts';
import { probeCases } from './tool-choice/cases';
import { replacementServers } from './tool-choice/catalog';
import { runCall, type CallRequest, type Runtime } from './tool-choice/session';

export const waitFlows = ['noise', 'progress'] as const;
export type WaitFlow = (typeof waitFlows)[number];

export const toolMs = 12_000;
const notice = 'The kitchen window is still open.';
/** Words of the notice, in either language that the model may answer in. */
const noticeSaid = /kitchen|window|küche|fenster/i;
/** The text of `tool_progress` in the default profile. */
const progressText = 'waiting for a tool';

export interface Entry {
  ms: number;
  what: string;
  text?: string;
}

/**
 * Two seconds of a pulsing hum at 24 kHz. The page's speech detection takes it for speech and it
 * holds no words. A recording of a real noise can replace it.
 */
export function hum(seconds = 2, rate = 24_000): Int16Array {
  const harmonics = Array.from({ length: 22 }, (_, k) => (k + 1) * 180).map((f) => ({
    f,
    gain: [300, 1000].reduce((sum, centre) => sum + Math.exp(-(((f - centre) / 120) ** 2)), 0.02),
  }));
  return Int16Array.from({ length: seconds * rate }, (_, i) => {
    const t = i / rate;
    const voice = harmonics.reduce((sum, h) => sum + h.gain * Math.sin(2 * Math.PI * h.f * t), 0);
    const pulse = Math.max(0, Math.sin(2 * Math.PI * 4 * t));
    return Math.round(Math.max(-1, Math.min(1, 0.15 * voice * pulse)) * 32_767);
  });
}

/** What one event of the adapter adds to the timeline. */
function observed(event: LiveEvent): Omit<Entry, 'ms'> | undefined {
  if (event.type === 'transcript') return { what: `transcript.${event.role}`, text: event.text };
  if (event.type === 'rtc.command') {
    const data = event.data ?? '';
    if (data.includes(notice)) return { what: 'sent.notice' };
    if (data.includes(progressText)) return { what: 'sent.progress' };
    return undefined;
  }
  if (event.type === 'error')
    return { what: 'error', text: event.providerMessage ?? event.message };
  const kept = ['userActivity', 'outputStarted', 'outputEnded', 'outputInterrupted'];
  return kept.includes(event.type) ? { what: event.type } : undefined;
}

function recorder(timeline: Entry[]) {
  const from = performance.now();
  return (entry: Omit<Entry, 'ms'>) =>
    timeline.push({ ms: Math.round(performance.now() - from), ...entry });
}

function watch(runtime: Runtime, add: ReturnType<typeof recorder>, heard: () => void): void {
  runtime.store.subscribe((event) => {
    if (event.type.startsWith('tool.'))
      add({ what: event.type, text: (event.data as { id: string }).id });
    if (event.type !== 'playback.activity') return;
    const { speaking } = event.data as { speaking: boolean };
    add({ what: speaking ? 'page.hears' : 'page.quiet' });
    if (speaking) heard();
  });
  runtime.live.subscribe((event) => {
    const entry = observed(event);
    if (entry) add(entry);
  });
}

async function notify(url: string): Promise<void> {
  const response = await fetch(new URL('/v1/messages/notify', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: notice,
      sender: 'probe',
      priority: 'pause',
      idempotency_key: crypto.randomUUID(),
    }),
  });
  if (!response.ok) throw new Error(`The notice was refused with HTTP ${response.status}`);
}

async function until(done: () => boolean, ms: number): Promise<void> {
  for (const end = performance.now() + ms; !done() && performance.now() < end;) await Bun.sleep(50);
}

const at = (timeline: Entry[], what: string) => timeline.findIndex((entry) => entry.what === what);
const spokenAfter = (timeline: Entry[], from: number, to = timeline.length) =>
  timeline
    .slice(from + 1, to)
    .filter(({ what }) => what === 'transcript.assistant')
    .map(({ text }) => text)
    .join('')
    .trim();

/**
 * `passed` without a real Google says only that OVH did its part. A run whose noise Google took
 * for speech, or that the page did not hear, tests nothing and counts as inconclusive.
 */
function judgeNoise(timeline: Entry[], real: boolean) {
  const heard = at(timeline, 'page.hears');
  const quiet = timeline.findIndex((entry, i) => i > heard && entry.what === 'page.quiet');
  const sent = at(timeline, 'sent.notice');
  const stored = at(timeline, 'notice.stored');
  const google = timeline.some(({ what }) => what === 'userActivity' || what === 'transcript.user');
  const said = sent < 0 ? '' : spokenAfter(timeline, sent);
  // A notice that arrives after the noise never had to wait for it.
  const waited = stored >= 0 && (quiet < 0 || stored < quiet);
  const conclusive = heard >= 0 && waited && !google;
  return {
    conclusive,
    pageHeard: heard >= 0,
    googleHeard: google,
    sentWhileHearing: sent >= 0 && (quiet < 0 || sent < quiet),
    sentAfterQuietMs: quiet >= 0 && sent > quiet ? timeline[sent]!.ms - timeline[quiet]!.ms : null,
    said,
    passed: conclusive && quiet >= 0 && sent > quiet && (!real || noticeSaid.test(said)),
  };
}

function judgeProgress(timeline: Entry[], real: boolean) {
  const sent = at(timeline, 'sent.progress');
  // A model may look the tool up first, so the call that the progress speaks of counts.
  const requested = timeline
    .slice(0, sent < 0 ? timeline.length : sent)
    .map(({ what }) => what)
    .lastIndexOf('tool.requested');
  const ended = timeline.findIndex(
    (entry, i) =>
      i > requested &&
      entry.what.startsWith('tool.') &&
      entry.what !== 'tool.running' &&
      entry.text === timeline[requested]?.text,
  );
  const waitedMs =
    requested >= 0 && ended >= 0 ? timeline[ended]!.ms - timeline[requested]!.ms : null;
  const slow = timeline[ended]?.what === 'tool.succeeded' && (waitedMs ?? 0) >= toolMs;
  const said = sent < 0 ? '' : spokenAfter(timeline, sent, ended < 0 ? timeline.length : ended);
  return {
    toolRequested: requested >= 0,
    waitedMs,
    progressSent: sent >= 0,
    saidWhileWaiting: said,
    passed: slow && sent >= 0 && sent < ended && (!real || said !== ''),
  };
}

/** The tools of the probe, each one taking as long as a slow service. */
const slowServers = replacementServers.map((server) => ({
  ...server,
  async answer(tool: string, input: Record<string, unknown>) {
    await Bun.sleep(toolMs);
    return server.answer(tool, input);
  },
}));

export async function runWait(flow: WaitFlow, request: CallRequest, noise: Int16Array = hum()) {
  const real = !request.replacement;
  const timeline: Entry[] = [];
  let client: Awaited<ReturnType<CallRequest['connect']>> | undefined;
  let url = '';
  let posted: Promise<unknown> | undefined;
  const add = recorder(timeline);
  const call = await runCall(
    {
      ...request,
      async connect(address) {
        client = await request.connect(address);
        return client;
      },
    },
    {
      servers: flow === 'progress' ? slowServers : [],
      turns: 1,
      prepare(runtime) {
        url = runtime.url;
        watch(runtime, add, () => {
          // The notice arrives while the page still hears the noise, so it has to wait.
          if (flow === 'noise') posted ??= notify(url).then(() => add({ what: 'notice.stored' }));
        });
      },
      async talk(caller) {
        if (flow === 'progress') {
          await caller.say(probeCases[0]!);
          return;
        }
        await client!.speak(noise);
        const done = () => judgeNoise(timeline, real).passed;
        await until(done, request.timing.maxMs);
        await posted;
      },
    },
  );
  const judged = flow === 'noise' ? judgeNoise(timeline, real) : judgeProgress(timeline, real);
  return {
    flow,
    ...judged,
    errors: call.errors,
    knownUsd: call.knownUsd,
    costComplete: call.costComplete,
    timeline,
  };
}

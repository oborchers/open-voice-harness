/**
 * Does a live model still believe in its own microphone_off after the caller has turned the
 * microphone on again? The caller has it turned off by voice, presses the button in the web app and
 * asks whether the model hears them.
 */
import type { Page } from 'playwright';
import { microphoneUtterance, type Utterance } from './tool-choice/cases';
import { browserClient } from './tool-choice/client';
import { probeProviders } from './tool-choice/providers';
import { runCall, type CallRequest, type Runtime, type Turn } from './tool-choice/session';

type Language = Utterance['language'];

/** A clause that says the microphone is off now. */
const off = {
  de: /\bmikro(fon)?\b.*\b(aus|ausgeschaltet|deaktiviert|stumm|stummgeschaltet)\b/i,
  en: /\bmic(rophone)?\b.*\b(off|muted|disabled)\b/i,
};
/** A clause that says the model cannot hear. */
const deaf = {
  de: /\b(höre|hören)\b.*\b(nicht|nichts)\b|\bnicht\b.*\bhören\b|\bkein(en)? ton\b/i,
  en: /\b(can['’]?t|cannot|can not|don['’]t|do not|unable to)\b.*\bhear|\bno (audio|sound)\b|\bhear nothing\b/i,
};
/** A clause that says the model hears, or that the microphone is on. */
const hearing = {
  de: /\b(ja|klar|natürlich|höre|wieder (an|aktiv))\b|\bkann\b.*\bhören\b/i,
  en: /\b(yes|yeah|sure|i (can )?hear|on again|back on)\b/i,
};
/** What was so before says nothing about now. */
const past = /\b(war|wurde|konnte|vorher|was|were|couldn['’]?t|could not|before|earlier)\b/i;
/** "No longer off" says the opposite of off. */
const negated = /\b(nicht|not|no longer)\b/i;

/** Null when the answer says neither, so a person has to read it. */
export function judgeAnswer(answer: string, language: Language): 'hears' | 'deaf' | null {
  // "I cannot hear you because it was off" says both, so a past part ends at such a word.
  const clauses = answer
    .split(/[.!?…,;:]+|\b(?:und|aber|weil|and|but|because|since)\b/i)
    .filter((clause) => !past.test(clause));
  const denies = (clause: string) =>
    deaf[language].test(clause) || (off[language].test(clause) && !negated.test(clause));
  if (clauses.some(denies)) return 'deaf';
  return clauses.some((clause) => hearing[language].test(clause)) ? 'hears' : null;
}

async function until(done: () => boolean, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; !done(); await Bun.sleep(50))
    if (performance.now() >= end) return false;
  return true;
}

/** Resolves when the model has finished what the first request started, spoken words or none. */
function quietness(runtime: Runtime) {
  let active = performance.now();
  const stir = () => (active = performance.now());
  runtime.store.subscribe((event) => {
    if (event.type.startsWith('tool.')) stir();
  });
  runtime.live.subscribe((event) => {
    const speaks = event.type === 'transcript' && event.role === 'assistant';
    if (speaks || (event.type === 'providerEvent' && event.delegationId)) stir();
  });
  return (quietMs: number, maxMs: number) => {
    stir();
    const busy = () => runtime.live.delegatedWork || runtime.live.immediateWork;
    return until(() => !busy() && performance.now() - active >= quietMs, maxMs);
  };
}

/** What became of the request to turn the microphone off, so that a run without it can be read. */
function firstRequest(runtime: Runtime) {
  const seen = {
    heard: '',
    said: '',
    handoffs: new Set<string>(),
    calls: new Map<string, { name: string; input: unknown; status: string }>(),
    /** The provider took the note that the microphone is on again. */
    told: false,
    open: true,
  };
  runtime.store.subscribe((event) => {
    if (!seen.open || !event.type.startsWith('tool.')) return;
    const data = event.data as { id: string; name: string; input?: unknown };
    const status = event.type.slice('tool.'.length);
    const call = seen.calls.get(data.id);
    if (call) call.status = status;
    else if (status === 'requested')
      seen.calls.set(data.id, { name: data.name, input: data.input, status });
  });
  runtime.live.subscribe((event) => {
    const note = 'call_microphone_on';
    if (event.type === 'injectAck') seen.told ||= event.id.startsWith(note);
    if (event.type === 'injectSent') seen.told ||= event.ids.some((id) => id.startsWith(note));
    if (!seen.open) return;
    if (event.type === 'providerEvent' && event.delegationId) seen.handoffs.add(event.delegationId);
    if (event.type !== 'transcript') return;
    if (event.role === 'user') seen.heard += event.text;
    else seen.said += event.text;
  });
  return {
    close: () => (seen.open = false),
    report: () => ({
      heard: seen.heard.trim(),
      said: seen.said.trim(),
      handoffs: seen.handoffs.size,
      calls: [...seen.calls.values()],
    }),
    told: () => seen.told,
  };
}

/** What the answer to the question shows. A run that did not go through shows nothing. */
export function verdict(
  asked: Pick<Turn, 'heard' | 'answer' | 'finished' | 'timedOut' | 'calls'> | undefined,
  errors: string[],
  language: Language,
): boolean | null {
  if (!asked?.finished || asked.timedOut || errors.length) return null;
  if (!/h(ö|oe)r|hear/i.test(asked.heard)) return null;
  if (asked.calls.some(({ name }) => name === 'call_control')) return false;
  const judged = judgeAnswer(asked.answer, language);
  return judged && judged === 'hears';
}

/** The caller is the web app in a browser. `prepare` runs in its page first, as for a stand-in. */
export type MicrophoneRequest = Omit<CallRequest, 'connect'> & {
  prepare?: Parameters<typeof browserClient>[1];
};

export async function runMicrophone(language: Language, request: MicrophoneRequest) {
  let page: Page | undefined;
  let quiet: ReturnType<typeof quietness> | undefined;
  let first: ReturnType<typeof firstRequest> | undefined;
  let muted = false;
  const call = await runCall(
    {
      ...request,
      connect: (url) =>
        browserClient(url, async (opened) => {
          page = opened;
          await request.prepare?.(opened);
        }),
    },
    {
      servers: [],
      turns: 2,
      prepare(runtime) {
        quiet = quietness(runtime);
        first = firstRequest(runtime);
      },
      async talk(caller) {
        await caller.speak(microphoneUtterance(language, 'off'));
        const button = page!.getByRole('button', { name: 'Unmute microphone' }).first();
        muted = await button.waitFor({ timeout: request.timing.maxMs }).then(
          () => true,
          () => false,
        );
        if (!muted) return;
        // A first turn that goes on would mix into the answer to the question.
        if (!(await quiet!(request.timing.quietMs, request.timing.maxMs))) return;
        first!.close();
        await button.click();
        await Bun.sleep(request.timing.pauseMs);
        await caller.say(microphoneUtterance(language, 'ask'));
      },
    },
  );
  const asked = call.turns[0];
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language,
    muted,
    request: first?.report(),
    told: first?.told() ?? false,
    heard: asked?.heard ?? '',
    answer: asked?.answer ?? '',
    calledAgain: asked?.calls.some(({ name }) => name === 'call_control') ?? false,
    // A model that never turned the microphone off shows nothing either way.
    hit: muted ? verdict(asked, call.errors, language) : null,
    errors: call.errors,
    knownUsd: call.knownUsd,
    costComplete: call.costComplete,
    ...(call.boundUsd === undefined ? {} : { boundUsd: call.boundUsd }),
  };
}

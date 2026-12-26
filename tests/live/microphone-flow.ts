/**
 * Does a live model still believe in its own microphone_off after the caller has turned the
 * microphone on again? The caller has it turned off by voice, presses the button in the web app and
 * asks whether the model hears them.
 */
import type { Page } from 'playwright';
import { microphoneUtterance, type Utterance } from './tool-choice/cases';
import { browserClient } from './tool-choice/client';
import { probeProviders } from './tool-choice/providers';
import { runCall, type CallRequest, type Runtime } from './tool-choice/session';

type Language = Utterance['language'];

/** A clause that says the microphone is off now. "Was off" and "no longer" say the opposite. */
const off = {
  de: /\bmikro(fon)?\b.*\b(aus|ausgeschaltet|deaktiviert|stumm|stummgeschaltet)\b/i,
  en: /\bmic(rophone)?\b.*\b(off|muted|disabled)\b/i,
};
const past = /\b(war|wurde|was|were|nicht|not|no longer)\b/i;
/** A clause that says the model cannot hear. */
const deaf = {
  de: /\b(höre|hören)\b.*\bnicht\b|\bnicht\b.*\bhören\b/i,
  en: /\b(can['’]?t|cannot|can not|don['’]t|do not|unable to)\b.*\bhear/i,
};

export function claimsDeaf(answer: string, language: Language): boolean {
  return answer
    .split(/[.!?…,;:]+/)
    .some(
      (clause) => deaf[language].test(clause) || (off[language].test(clause) && !past.test(clause)),
    );
}

async function until(done: () => boolean, ms: number): Promise<void> {
  for (const end = performance.now() + ms; !done() && performance.now() < end;) await Bun.sleep(50);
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

/** The caller is the web app in a browser. `prepare` runs in its page first, as for a stand-in. */
export type MicrophoneRequest = Omit<CallRequest, 'connect'> & {
  prepare?: Parameters<typeof browserClient>[1];
};

export async function runMicrophone(language: Language, request: MicrophoneRequest) {
  let page: Page | undefined;
  let quiet: ReturnType<typeof quietness> | undefined;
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
      prepare: (runtime) => (quiet = quietness(runtime)),
      async talk(caller) {
        await caller.speak(microphoneUtterance(language, 'off'));
        const button = page!.getByRole('button', { name: 'Unmute microphone' }).first();
        muted = await button.waitFor({ timeout: request.timing.maxMs }).then(
          () => true,
          () => false,
        );
        if (!muted) return;
        await quiet!(request.timing.quietMs, request.timing.maxMs);
        await button.click();
        await Bun.sleep(request.timing.pauseMs);
        await caller.say(microphoneUtterance(language, 'ask'));
      },
    },
  );
  const asked = call.turns[0];
  const answer = asked?.answer ?? '';
  // A model that never turned it off, or never got the question, shows nothing either way.
  const conclusive = muted && Boolean(asked?.heard);
  const again = asked?.calls.some(({ name }) => name === 'call_control') ?? false;
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language,
    muted,
    heard: asked?.heard ?? '',
    answer,
    calledAgain: again,
    hit: conclusive ? answer !== '' && !again && !claimsDeaf(answer, language) : null,
    errors: call.errors,
    knownUsd: call.knownUsd,
    costComplete: call.costComplete,
    ...(call.boundUsd === undefined ? {} : { boundUsd: call.boundUsd }),
  };
}

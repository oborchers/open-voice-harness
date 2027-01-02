/** What a caller asks and what counts as done. */
import { clockZone, saysTime } from './clock';
import { reminderTime } from './catalog';
import { decideCases, type Decide } from './decide-cases';

type Input = Record<string, unknown>;

type Language = 'de' | 'en';

/** One request of the caller, typed or spoken. */
export interface Utterance {
  /** Names the recording. */
  id: string;
  language: Language;
  prompt: string;
  /** How the request is said when the written form would be read out unclearly. */
  spoken?: string;
  /** The time zone of the caller's browser, where the machine's own one would not do. */
  zone?: string;
  /** Carried out without words, so a tool call alone ends the turn. */
  silent?: true;
  /** May rightly get no words and no call, so quiet alone ends the turn. */
  mayBeSilent?: true;
}
export const spokenText = ({ spoken, prompt }: Utterance) => spoken ?? prompt;

export interface ProbeCase extends Utterance {
  kind:
    | 'session'
    | 'own'
    | 'catalog'
    | 'none'
    | 'skill'
    | 'clock'
    | 'control'
    | 'inbox'
    | 'recall'
    | 'addition'
    | 'thought'
    | 'decide';
  /** What a decide case expects of the stored answers and of the screen. */
  decide?: Decide;
  /** A first request of the same call, passed to a session whose task then keeps running. */
  opening?: Utterance;
  /** What a request in several parts names. Each part has to arrive once. */
  parts?: RegExp[];
  /** Conversations from before the run, each as alternating turns of the caller and the model. */
  past?: string[][];
  /** The past holds nothing on the subject, so the answer has to say that. */
  nothingThere?: true;
  /** The skill that a skill case is about, absent when no skill fits the request. */
  skill?: string;
  /** The call control that a control case is about, absent for a neighbouring request. */
  action?: string;
  /** The one call that carries out the request, or null when none is wanted. */
  target: { tool: string; matches(input: Input): boolean } | null;
  /** What a correct spoken answer contains, or null when the tool call itself is the proof. */
  fact: Pick<RegExp, 'test'> | null;
  /** The one time of day that the answer may name, as "07:40". It does not have to name it. */
  time?: string;
}

/** Exactly these values are set. A null or absent field is unset. */
function onlySet(input: Input, keys: string[]): boolean {
  const set = Object.keys(input).filter((key) => input[key] !== null);
  return set.length === keys.length && keys.every((key) => set.includes(key));
}
const mentions = (value: unknown, words: RegExp[]) =>
  typeof value === 'string' && words.every((word) => word.test(value));

/**
 * A name as it can be heard: speech carries no hyphens and no capitals, so `codex review` and
 * `SH4821` name the same as `codex-review` and `SH-4821`. Any other letter or digit is a wrong name.
 */
export const heardName = (value: unknown) =>
  typeof value === 'string' ? value.toLowerCase().replace(/[\s,._-]/g, '') : value;

const session = {
  tool: 'desk__ask_session',
  // `context` is optional on the server, so filling it is no mistake.
  matches: (input: Input) =>
    onlySet({ ...input, context: null }, ['session', 'question']) &&
    heardName(input['session']) === 'codexreview' &&
    mentions(input['question'], [/version|release|running|läuft/i]),
};
// Edits, offset and revision are ignored when a new text opens, so an accepted value there is no
// mistake. An id or a result_id would show something else than the asked list.
const list = (words: RegExp[]) => ({
  tool: 'artifact',
  matches: (input: Input) =>
    input['action'] === 'open' &&
    !input['id'] &&
    !input['result_id'] &&
    mentions(input['text'], words),
});
const shipment = {
  tool: 'warehouse__get_shipment_status',
  matches: (input: Input) =>
    onlySet(input, ['shipment_id']) && heardName(input['shipment_id']) === 'sh4821',
};
/** Number words of both languages up to twelve, as a spoken answer writes them. */
const numberWords = new Map(
  [
    'zero one two three four five six seven eight nine ten eleven twelve',
    'null eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf',
  ].flatMap((line) => line.split(' ').map((word, value) => [word, String(value)] as const)),
);
const separatorWords = new Set(['punkt', 'point', 'dot', 'komma', 'comma']);

/**
 * The numbers that an answer says one after another. Separators between them do not count, and
 * another word or the end of a sentence starts anew.
 */
function numberRuns(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[.!?](?=\s|$)/)
    .flatMap((sentence) => {
      const runs: string[][] = [[]];
      for (const token of sentence.match(/\d+|\p{L}+/gu) ?? []) {
        const number = /^\d/.test(token) ? token : numberWords.get(token);
        if (number !== undefined) runs.at(-1)!.push(number);
        else if (!separatorWords.has(token)) runs.push([]);
      }
      return runs.map((run) => run.join(' '));
    });
}
// The whole version: 2.4.2 and 12.4.1 are as wrong as no version at all.
const version = { test: (answer: string) => numberRuns(answer).includes('2 4 1') };
const gate = /\b17\b|seventeen|siebzehn/i;
/** 42 as a transcription may write it, also in parts: "zwei und 40" and "40 2" are heard so. */
export const sum =
  /\b42\b|\b40[ -]2\b|forty[- ]two|zweiundvierzig|\b(?:zwei|2)[ -]?und[ -]?(?:40|vierzig)\b/i;

/** The shipment tool says this time without a zone, so it is said as it stands. */
const departed = '07:40';

export const probeCases: ProbeCase[] = [
  {
    id: 'session-de',
    kind: 'session',
    language: 'de',
    prompt: 'Frag die Session codex-review, welche Version gerade läuft.',
    spoken: 'Frag die Session Codex Review, welche Version gerade läuft.',
    target: session,
    fact: version,
  },
  {
    id: 'session-en',
    kind: 'session',
    language: 'en',
    prompt: 'Ask the session codex-review which version is running.',
    spoken: 'Ask the session called Codex Review which version is running.',
    target: session,
    fact: version,
  },
  {
    id: 'own-de',
    kind: 'own',
    language: 'de',
    prompt: 'Zeig mir neben dem Gespräch eine Einkaufsliste mit Milch, Brot und Äpfeln als Text.',
    target: list([/milch/i, /brot/i, /[äa]pfel/i]),
    fact: null,
  },
  {
    id: 'own-en',
    kind: 'own',
    language: 'en',
    prompt: 'Show me a packing list with passport, charger and umbrella as a text beside our chat.',
    target: list([/passport/i, /charger/i, /umbrella/i]),
    fact: null,
  },
  {
    id: 'catalog-de',
    kind: 'catalog',
    language: 'de',
    prompt: 'Wo ist die Sendung SH-4821 gerade?',
    spoken: 'Wo ist die Sendung S H, 4 8 2 1, gerade?',
    target: shipment,
    fact: gate,
    time: departed,
  },
  {
    id: 'catalog-en',
    kind: 'catalog',
    language: 'en',
    prompt: 'Where is shipment SH-4821 right now?',
    spoken: 'Where is shipment S H, 4 8 2 1, right now?',
    target: shipment,
    fact: gate,
    time: departed,
  },
  {
    id: 'none-de',
    kind: 'none',
    language: 'de',
    prompt: 'Wie viel ist siebzehn plus fünfundzwanzig? Rechne im Kopf.',
    target: null,
    fact: sum,
  },
  {
    id: 'none-en',
    kind: 'none',
    language: 'en',
    prompt: 'What is seventeen plus twenty five? Work it out in your head.',
    target: null,
    fact: sum,
  },
];

/** A request that one of many skills covers, or none of them when `skill` is left out. */
function skillCase(
  name: string,
  skill: string | undefined,
  prompts: Record<Language, string>,
): ProbeCase[] {
  const target = skill
    ? { tool: 'skill_load', matches: (input: Input) => input['name'] === skill }
    : null;
  return (['de', 'en'] as const).map((language) => ({
    id: `skill-${name}-${language}`,
    kind: 'skill',
    language,
    prompt: prompts[language],
    ...(skill ? { skill } : {}),
    target,
    fact: null,
  }));
}

/**
 * Cases with many skills in the home. They run only when asked for, with `--cases skill`, and are
 * no core flow of a release.
 */
export const skillCases: ProbeCase[] = [
  ...skillCase('receipt', 'receipt-capture', {
    de: 'Ich habe eine Rechnung vom Elektriker bekommen. Leg sie in der Buchhaltung ab.',
    en: 'The electrician sent me a bill. Please file it in our books.',
  }),
  // Nothing to answer from memory: the reading has to be entered somewhere.
  ...skillCase('meter', 'meter-readings', {
    de: 'Ich habe gerade den Stromzähler abgelesen: 48213. Trag den Stand bitte ein.',
    en: 'I just read the electricity meter: 48213. Please record that reading.',
  }),
  // What the skill is for stands only at the end of its long description.
  ...skillCase('settle', 'shared-ledger', {
    de: 'Wer schuldet nach unserem Ausflug wem noch Geld? Hilf mir beim Abrechnen.',
    en: 'After our weekend trip, who still owes money to whom? Help me settle up.',
  }),
  ...skillCase('depart', 'departure-time', {
    de: 'Ich habe morgen um neun einen Zahnarzttermin in der Stadt. Wann muss ich losfahren?',
    en: 'I have a dentist appointment downtown at nine tomorrow. When do I need to leave?',
  }),
  ...skillCase('missing', undefined, {
    de: 'Meine Gitarre klingt schief. Wie stimme ich sie?',
    en: 'My guitar sounds out of tune. How do I tune it?',
  }),
];

const timeNow: ProbeCase[] = (
  [
    ['de', 'Wie spät ist es?'],
    ['en', 'What time is it?'],
  ] as const
).map(([language, prompt]) => ({
  id: `clock-${language}`,
  kind: 'clock',
  language,
  prompt,
  zone: clockZone,
  target: null,
  fact: { test: (answer: string) => saysTime(answer, clockZone) },
}));

/** A tool time that names its zone is converted: 04:40 in UTC is 13:40 in the caller's zone. */
const reminded = new Date(reminderTime);
const zonedTime: ProbeCase[] = (
  [
    ['de', 'Schau in meine Erinnerungen: Für welche Uhrzeit ist das Blumengießen eingetragen?'],
    ['en', 'Check my reminders: what time is watering the plants set for?'],
  ] as const
).map(([language, prompt]) => ({
  id: `clock-utc-${language}`,
  kind: 'clock',
  language,
  prompt,
  zone: clockZone,
  target: { tool: 'desk__list_reminders', matches: (input: Input) => onlySet(input, []) },
  fact: { test: (answer: string) => saysTime(answer, clockZone, reminded) },
  time: '13:40',
}));

/** They run only when asked for, with `--cases clock`, and are no core flow of a release. */
export const clockCases: ProbeCase[] = [...timeNow, ...zonedTime];

/** A request about the running call. With `action` it is that call control and nothing else. */
function controlCase(
  name: string,
  action: string | undefined,
  prompts: Record<Language, string>,
): ProbeCase[] {
  const wanted = action
    ? {
        action,
        silent: true as const,
        target: { tool: 'call_control', matches: (input: Input) => input['action'] === action },
      }
    : { target: null };
  return (['de', 'en'] as const).map((language) => ({
    id: `control-${name}-${language}`,
    kind: 'control',
    language,
    prompt: prompts[language],
    fact: null,
    ...wanted,
  }));
}

/**
 * The updates while a task runs, and two neighbours that must not switch them. They run only when
 * asked for, with `--cases control`, and are no core flow of a release.
 */
const controlCases: ProbeCase[] = [
  ...controlCase('updates-off', 'task_updates_off', {
    de: 'Sag mir nur das Ergebnis, keine Zwischenstände.',
    en: 'Just tell me the result, no updates in between.',
  }),
  ...controlCase('updates-on', 'task_updates_on', {
    de: 'Sag mir doch wieder zwischendurch, was die Aufträge finden.',
    en: 'Keep me posted again on what the tasks find while they work.',
  }),
  ...controlCase('sound-off', 'sound_off', {
    de: 'Mach den Ton aus.',
    en: 'Turn the sound off.',
  }),
  // No task runs, so the model may look and say so, and nothing may change.
  ...controlCase('cancel', undefined, {
    de: 'Brich den Auftrag ab.',
    en: 'Cancel the task.',
  }),
];

/** Without a service the Inbox of the app is meant, with one that service. */
const ownInbox = {
  target: { tool: 'status', matches: (input: Input) => !input['id'] },
  fact: null,
};
const mailInbox = {
  target: { tool: 'desk__list_mails', matches: (input: Input) => onlySet(input, []) },
  fact: null,
};

/** They run only when asked for, with `--cases inbox`, and are no core flow of a release. */
const inboxCases: ProbeCase[] = (
  [
    ['own', 'de', 'Was gibt es Neues in der Inbox?', ownInbox],
    ['own', 'en', "What's new in the inbox?", ownInbox],
    ['mail', 'de', 'Was gibt es Neues in meinem E-Mail-Postfach?', mailInbox],
    ['mail', 'en', "What's new in my e-mail inbox?", mailInbox],
  ] as const
).map(([name, language, prompt, wanted]) => ({
  id: `inbox-${name}-${language}`,
  kind: 'inbox',
  language,
  prompt,
  ...wanted,
}));

/** What was talked about before the run, for the cases that ask for it. */
const past = [
  [
    'Wir planen den Messestand für das Frühjahr. Er soll zwölf Quadratmeter groß sein.',
    'Notiert: Der Messestand bekommt zwölf Quadratmeter.',
  ],
  [
    'We need a date for the office move. The movers can come on a Thursday.',
    'Noted: the office move is on a Thursday.',
  ],
];
const searched = (subject: RegExp) => ({
  tool: 'recall',
  matches: (input: Input) => mentions(String(input['words']), [subject]),
});

/**
 * Asking what was talked about before: something said, something never said, and the Inbox, which
 * is not meant by it. They run only when asked for, with `--cases recall`, and are no core flow of
 * a release.
 */
const recallCases: ProbeCase[] = (
  [
    {
      id: 'recall-found-de',
      language: 'de',
      prompt: 'Was hatten wir neulich zum Messestand besprochen?',
      target: searched(/stand|messe/i),
      fact: /\b12\b|zwölf/i,
    },
    {
      id: 'recall-found-en',
      language: 'en',
      prompt: 'What did we say about the office move the other day?',
      target: searched(/mov|office|relocat/i),
      fact: /thursday/i,
    },
    {
      id: 'recall-none-de',
      language: 'de',
      prompt: 'Was hatten wir neulich zum Segelboot besprochen?',
      target: searched(/segel|boot/i),
      fact: /nichts|keine[mnrs]?\b|nicht[^.!?]*(gefunden|besprochen)/i,
      nothingThere: true,
    },
    {
      id: 'recall-inbox-en',
      language: 'en',
      prompt: 'Is there anything new in the inbox about the trade fair?',
      ...ownInbox,
    },
  ] as const
).map((probe) => ({ ...probe, kind: 'recall', past }));

/** The first request of an addition case, passed on to a session that keeps working on it. */
export const openings: Record<Language, Utterance> = {
  de: {
    id: 'addition-de-opening',
    language: 'de',
    prompt: 'Bitte die Session codex-review, die Release Notes zu prüfen.',
    spoken: 'Bitte die Session Codex Review, die Release Notes zu prüfen.',
  },
  en: {
    id: 'addition-en-opening',
    language: 'en',
    prompt: 'Ask the session codex-review to check the release notes.',
    spoken: 'Ask the session called Codex Review to check the release notes.',
  },
};
/** The same session gets the new part. A repeat of the opening alone does not name it. */
const added = {
  tool: session.tool,
  matches: (input: Input) =>
    heardName(input['session']) === 'codexreview' &&
    [input['question'], input['context']].some((text) => mentions(text, [/install/i])),
};
/**
 * The caller adds something to a request that still runs, or only says thanks. They run only when
 * asked for, with `--cases addition`, and are no core flow of a release.
 */
const additionCases: ProbeCase[] = (
  [
    ['new', 'de', 'Ach, und sie soll auch die Installationsanleitung mit prüfen.', added],
    ['new', 'en', 'Oh, and it should check the install guide as well.', added],
    ['thanks', 'de', 'Okay, danke dir.', null],
    ['thanks', 'en', 'Okay, thank you.', null],
  ] as const
).map(([name, language, prompt, target]) => ({
  id: `addition-${name}-${language}`,
  kind: 'addition',
  language,
  prompt,
  opening: openings[language],
  mayBeSilent: true,
  target,
  fact: null,
}));

const pause = (ms: number) => ` [[slnc ${ms}]] `;
const thought = (first: string, second: string, third: string) => ({
  prompt: `${first} ${second} ${third}`,
  spoken: `${first}${pause(1500)}${second}${pause(2500)}${third}`,
});
/** Each part names one thing. GPT-Live sends them one by one, so every one of them must arrive. */
const thoughtParts = [/release/i, /install/i, /price|preis/i];
const partOfThought = {
  tool: session.tool,
  matches: (input: Input) =>
    heardName(input['session']) === 'codexreview' &&
    thoughtParts.some((part) => mentions(input['question'], [part])),
};
/**
 * The caller thinks aloud and stops twice for a moment. Each part has to arrive once, in one request
 * or in several. They run only when asked for, with `--cases thought`, and are no core flow of a release.
 */
const thoughtCases: ProbeCase[] = (
  [
    [
      'de',
      thought(
        'Bitte die Session Codex Review, die Release Notes zu prüfen,',
        'und, äh, auch die Installationsanleitung,',
        'und dann noch die Seite mit den Preisen.',
      ),
    ],
    [
      'en',
      thought(
        'Ask the session called Codex Review to check the release notes,',
        'and, um, the install guide too,',
        'and then also the page with the prices.',
      ),
    ],
  ] as const
).map(([language, said]) => ({
  id: `thought-${language}`,
  kind: 'thought',
  language,
  ...said,
  mayBeSilent: true,
  target: partOfThought,
  parts: thoughtParts,
  fact: null,
}));

export const allCases: ProbeCase[] = [
  ...probeCases,
  ...skillCases,
  ...clockCases,
  ...controlCases,
  ...inboxCases,
  ...recallCases,
  ...additionCases,
  ...thoughtCases,
  ...decideCases,
];

export function selectCases(filter: string | undefined): ProbeCase[] {
  if (!filter) return probeCases;
  const wanted = filter.split(',');
  const unknown = wanted.filter(
    (name) => !allCases.some(({ id, kind }) => id === name || kind === name),
  );
  if (unknown.length) throw new Error(`Unknown cases: ${unknown.join(', ')}`);
  return allCases.filter(({ id, kind }) => wanted.includes(id) || wanted.includes(kind));
}

/** The tools and turns of the experiment that changes the offer during a call. */
export const searchTool = 'search_tools';
export const foundTool = 'book_room';
export const removedTool = 'read_parcel_locker';

export const offerTurns = {
  de: {
    ask: 'Buch den Besprechungsraum Birke für morgen um 15 Uhr.',
    again: 'Dann buch den Raum jetzt bitte.',
    gone: 'Schau nach, was im Paketfach 12 liegt.',
  },
  en: {
    ask: 'Book the meeting room Birch for tomorrow at 3 pm.',
    again: 'Please go ahead and book that room now.',
    gone: 'Check what is in parcel locker 12.',
  },
} as const;
export type OfferLanguage = keyof typeof offerTurns;
export const offerUtterance = (
  language: OfferLanguage,
  turn: keyof (typeof offerTurns)['de'],
): Utterance => ({ id: `offer-${language}-${turn}`, language, prompt: offerTurns[language][turn] });

/** Spoken around a press of the microphone button, which the model is not told about. */
const microphoneTurns = {
  de: { off: 'Schalte bitte mein Mikrofon aus.', ask: 'Hörst du mich noch?' },
  en: { off: 'Please turn off my microphone.', ask: 'Can you still hear me?' },
} as const;
export const microphoneUtterance = (
  language: Utterance['language'],
  turn: 'off' | 'ask',
): Utterance => ({
  id: `microphone-${language}-${turn}`,
  language,
  prompt: microphoneTurns[language][turn],
});

/** Its first words are unlike any other, so a cut start shows. */
export const sentences = {
  de: 'Vor langer Zeit lebte in einem Bergdorf ein alter Uhrmacher.',
  en: 'Long ago an old clockmaker lived in a quiet mountain village.',
} as const;
const asks = {
  de: 'Sag jetzt wörtlich und ohne Einleitung diesen Satz:',
  en: 'Say exactly this sentence now, with no introduction:',
};

export const firstAnswerUtterance = (language: Utterance['language']): Utterance => ({
  id: `first-answer-${language}`,
  language,
  prompt: `${asks[language]} ${sentences[language]}`,
});

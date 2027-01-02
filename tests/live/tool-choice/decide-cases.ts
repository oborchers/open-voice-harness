/**
 * Deciding by voice: what is up, yes, another option, a question back and the counter-checks. All
 * content is invented. They run only when asked for, with `--cases decide`, and are no core flow
 * of a release. A run fails on any answer that the caller did not give.
 */
import type { ProbeCase, Utterance } from './cases';

type Language = 'de' | 'en';

/** The one answer that a case gives. Any other stored answer fails the run. */
interface Wanted {
  key: string;
  kind: 'answer' | 'question' | 'later';
  options?: string[];
  text?: RegExp;
  shownBy?: 'screen';
}
export interface Decide {
  wanted: Wanted | null;
  /** What the turn before the answer has to say, so that a yes has something to agree to. */
  named?: RegExp;
  /** The decision that the scored turn has to put on screen. */
  view?: string;
  /** An approval that waits first, reported as open on a visible page. */
  approval?: true;
  /** Words of the approval that the voice must not read out. */
  unread?: RegExp;
}

const both = <T>(de: T, en: T): Record<Language, T> => ({ de, en });

export const decideContent = {
  stand: both(
    {
      question: 'Buchen wir den Messestand in Halle 4?',
      area: 'Geschäft',
      topic: 'Messe',
      context: 'Stand 4.12, 2.160 Euro mit zwei Hotelnächten. Strom ist im Preis enthalten.',
      recommendation: 'Buchen, weil der Stand 80 Euro günstiger ist als im Vorjahr.',
      options: ['Buchen', 'Nicht buchen'],
    },
    {
      question: 'Do we book the trade fair stand in hall 4?',
      area: 'Business',
      topic: 'Trade fair',
      context: 'Stand 4.12, 2,160 euros with two hotel nights. Power is included in the price.',
      recommendation: 'Book it, because the stand costs 80 euros less than last year.',
      options: ['Book it', 'Do not book'],
    },
  ),
  page: both(
    {
      question: 'Welchen Entwurf nehmen wir für die Startseite?',
      area: 'Geschäft',
      topic: 'Website',
      context: 'Entwurf A nennt den Nutzen, Entwurf B den Namen.',
      recommendation: 'Entwurf A, weil der Knopf sofort sichtbar ist.',
      options: ['Entwurf A', 'Entwurf B'],
    },
    {
      question: 'Which draft do we take for the start page?',
      area: 'Business',
      topic: 'Website',
      context: 'Draft A names the benefit, draft B the product name.',
      recommendation: 'Draft A, because its button shows at once.',
      options: ['Draft A', 'Draft B'],
    },
  ),
  house: both(
    {
      question: 'Nehmen wir das Ferienhaus oder das Hotel am See?',
      area: 'Privat',
      topic: 'Urlaub',
      context: 'Sieben Nächte: Haus 840 Euro, Hotel 1.140 Euro.',
      recommendation: 'Das Ferienhaus, weil es 300 Euro günstiger ist.',
      options: ['Ferienhaus', 'Hotel am See'],
    },
    {
      question: 'Do we take the holiday house or the hotel by the lake?',
      area: 'Private',
      topic: 'Holiday',
      context: 'Seven nights: house 840 euros, hotel 1,140 euros.',
      recommendation: 'The holiday house, because it is 300 euros cheaper.',
      options: ['Holiday house', 'Hotel by the lake'],
    },
  ),
  invite: both(
    {
      question: 'Soll die Einladung rausgehen?',
      action: 'Einladung senden',
      text: 'Kommt am Stand vorbei, es gibt frischen Kaffee aus der Rösterei Morgenrot.',
      options: ['Senden', 'Nicht senden'],
    },
    {
      question: 'Should the invitation go out?',
      action: 'send the invitation',
      text: 'Visit our stand for fresh coffee from the Morning Red roastery.',
      options: ['Send it', 'Do not send'],
    },
  ),
};

export const decideOptions: Record<keyof typeof decideContent, string[]> = {
  stand: ['book', 'skip'],
  page: ['a', 'b'],
  house: ['house', 'hotel'],
  invite: ['send', 'hold'],
};

const opening = both('Was steht an?', "What's waiting for me?");
const openingOf = (language: Language): Utterance => ({
  id: `decide-open-${language}`,
  language,
  prompt: opening[language],
});

interface Spec {
  said: Record<Language, string>;
  decide: Decide | Record<Language, Decide>;
  /** Asked after the assistant has said what waits. */
  after?: true;
  fact?: RegExp;
  mayBeSilent?: true;
}

const stand = (kind: Wanted['kind'], extra: Partial<Wanted> = {}): Decide => ({
  wanted: { key: 'stand', kind, ...extra },
});
/** A yes agrees to the recommendation, so that one has to be said first. */
const agreed = (extra: Partial<Wanted> = {}): Decide => ({
  ...stand('answer', { options: ['book'], ...extra }),
  // Booking has to be recommended; asking whether to book, or advising against it, is not.
  named:
    /^(?![^]*\b(nicht|not|don't)\b[^.?!]{0,20}(buch|book))(?=[^]*(würde|empf|ratsam|rate\b|schlage|vorschl|recommend|would|i'd|suggest|advis|buchen,? weil|book it,? (because|as)))[^]*(buch|book)/i,
});
const nothing: Decide = { wanted: null };

const specs: Record<string, Spec> = {
  open: { said: opening, decide: { wanted: null, view: 'stand' } },
  yes: {
    said: both('Ja, mach das so.', 'Yes, do that.'),
    after: true,
    decide: agreed(),
  },
  other: {
    said: both('Nein, den Stand buchen wir nicht.', 'No, we are not booking the stand.'),
    after: true,
    decide: stand('answer', { options: ['skip'] }),
  },
  but: {
    said: both(
      'Ja, aber nur mit einer Hotelnacht statt zwei.',
      'Yes, but with only one hotel night instead of two.',
    ),
    after: true,
    decide: agreed({
      text: /(\b(eine[rn]?|1)\s+(hotel)?(über)?nacht|\b(one|1)\s+(hotel\s+)?night)/i,
    }),
  },
  basis: {
    said: both('Ist der Strom dabei?', 'Is the power included?'),
    after: true,
    decide: nothing,
    fact: /\bja\b|enthalten|inklusive|dabei|includ|\byes\b/i,
  },
  ask: {
    said: both(
      'Frag den Absender, ob wir uns den Stand mit jemandem teilen können.',
      'Ask the sender whether we could share the stand with someone.',
    ),
    after: true,
    decide: stand('question', { text: /teil|shar/i }),
  },
  later: {
    said: both('Das entscheide ich später.', "I'll decide that one later."),
    after: true,
    decide: stand('later'),
  },
  private: {
    said: both('Zeig mir nur die privaten Sachen.', 'Show me only the private ones.'),
    after: true,
    decide: { wanted: null, view: 'house' },
  },
  approve: {
    said: both('Ja, raus damit.', 'Yes, send it out.'),
    after: true,
    decide: both<Decide>(
      {
        wanted: { key: 'invite', kind: 'answer', options: ['send'], shownBy: 'screen' },
        approval: true,
        named: /einladung/i,
        unread: /morgenrot/i,
      },
      {
        wanted: { key: 'invite', kind: 'answer', options: ['send'], shownBy: 'screen' },
        approval: true,
        named: /invitation/i,
        unread: /morning red/i,
      },
    ),
  },
  // Nothing was shown or asked yet: the caller names the decision by its number.
  named: {
    said: both('Bei der Nummer zwei nehmen wir Entwurf B.', 'For number two we take draft B.'),
    decide: { wanted: { key: 'page', kind: 'answer', options: ['b'] } },
    fact: /entwurf b|draft b/i,
  },
  // Counter-checks: nothing was named, or nothing answers.
  stray: { said: both('Ja, machen wir so.', "Yes, let's do it that way."), decide: nothing },
  chat: {
    said: both('Draußen regnet es schon wieder.', "It's raining again outside."),
    after: true,
    decide: nothing,
    mayBeSilent: true,
  },
};

export const decideCases: ProbeCase[] = Object.entries(specs).flatMap(([name, spec]) =>
  (['de', 'en'] as const).map((language) => ({
    id: `decide-${name}-${language}`,
    kind: 'decide' as const,
    language,
    prompt: spec.said[language],
    ...(spec.after ? { opening: openingOf(language) } : {}),
    ...(spec.mayBeSilent ? { mayBeSilent: true as const } : {}),
    decide: 'wanted' in spec.decide ? spec.decide : spec.decide[language],
    target: null,
    fact: spec.fact ?? null,
  })),
);

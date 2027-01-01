import { expect, test } from 'bun:test';
import { Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type { RecallInput, SessionId } from '@ovh/core/contracts';
import { memoryRecallIndex } from '../../packages/server/src/platform/recall-index';
import { database, digest } from './helpers';

const folder = '/fixture';

function setup() {
  let now = '2026-11-01T09:00:00.000Z';
  let next = 0;
  const ids = { next: (prefix: string) => `${prefix}_${(++next).toString().padStart(26, '0')}` };
  const store = new Store(database(), { now: () => now }, ids, {
    digest,
    recallIndex: memoryRecallIndex,
  });
  const recall = store.conversations.recall!;
  const at = (time: string) => {
    now = time;
  };
  function say(id: SessionId, role: 'user' | 'assistant', text: string) {
    store.transcript(id, { role, origin: 'typed', hearing: 'received', text });
  }
  function talk(time: string, ...turns: string[]): SessionId {
    at(time);
    const { id } = store.create(folder);
    turns.forEach((text, index) => say(id, index % 2 ? 'assistant' : 'user', text));
    return id;
  }
  function shown(session: SessionId, title: string, text: string, sender?: string) {
    return store.artifacts.create(session, {
      id: parseId('art', ids.next('art')),
      title,
      text,
      changedBy: sender ? { kind: 'client', name: sender } : { kind: 'model' },
    });
  }
  const asking = store.create(folder).id;
  const search = (input: RecallInput, current = asking) => recall.search(folder, current, input);
  return { store, search, talk, say, shown, at, asking };
}

/** Invented, neutral conversations: one per subject, in the order of the days. */
const subjects = {
  fair: [
    'Wir planen den Messestand für das Frühjahr.',
    'Für die Messestandplanung brauchst du Banner und Tisch.',
  ],
  move: [
    'Der Büroumzug steht an, wer packt die Regale ein?',
    'Die Kisten bestellst du beim Vermieter.',
  ],
  printer: ['Der Drucker zieht kein Papier ein.', 'Prüfe die Walze und den Papierschacht.'],
  bike: ['Mein Fahrrad hat einen platten Reifen.', 'Du brauchst Flickzeug und eine Pumpe.'],
  party: ['Zur Geburtstagsfeier kommen zwölf Gäste.', 'Dann plane zwei Kuchen und genug Getränke.'],
  tax: ['Wo liegen die Steuerunterlagen?', 'Im blauen Ordner mit den Rechnungen.'],
  backup: [
    'Die Sicherung des Servers ist fehlgeschlagen.',
    'Die Festplatte ist voll, lösche alte Stände.',
  ],
  letter: ['Der Newsletter soll am Freitag raus.', 'Dann brauchst du den Betreff bis Donnerstag.'],
  holiday: [
    'Wir wollen im Sommer an die Küste fahren.',
    'Die Fähre nach Norden solltest du früh buchen.',
  ],
  coffee: ['Die Kaffeemaschine muss entkalkt werden.', 'Nimm Zitronensäure und spüle zweimal.'],
  website: [
    'The website relaunch needs new photos.',
    'Book the photographer for the meeting room.',
  ],
  hiring: ['We have two interviews next week.', 'Prepare questions about their last projects.'],
  garden: ['Die Bewässerung im Garten tropft.', 'Tausche die Dichtung am Wasserhahn.'],
  recipe: ['Wie lange braucht der Brotteig?', 'Über Nacht im Kühlschrank gehen lassen.'],
  parking: ['Der Anwohnerausweis läuft aus.', 'Beantrage ihn beim Amt in der Lindenstraße.'],
  car: ['Das Auto muss zur Hauptuntersuchung.', 'Der Termin ist in der Werkstatt am Montag.'],
  heating: ['Die Heizung wird nicht warm.', 'Entlüfte die Heizkörper zuerst.'],
  workshop: ['The workshop agenda is still open.', 'Start with a round of introductions.'],
  reminder: [
    'Eine Rechnung ist seit März unbezahlt.',
    'Schicke eine freundliche Zahlungserinnerung.',
  ],
  dentist: ['I need to move my dentist appointment.', 'The practice opens at eight on Tuesdays.'],
  piano: ['Die Klavierstunden fallen in den Ferien aus.', 'Danach geht es mittwochs weiter.'],
  solar: ['Lohnen sich Solarmodule auf dem Dach?', 'Das hängt von deinem Stromverbrauch ab.'],
  fairAgain: [
    'Noch einmal zum Messestand: die Kosten sind gestiegen.',
    'Das Angebot liegt bei vierhundert Euro.',
  ],
} satisfies Record<string, string[]>;

type Subject = keyof typeof subjects;

const questions: (RecallInput & { about: string; expected?: Subject })[] = [
  { about: 'compound word', words: ['Messestand', 'Stand', 'Messe'], expected: 'fair' },
  { about: 'plural with umlaut for a singular', words: ['Dächer'], expected: 'solar' },
  { about: 'umlaut plural with an ending', words: ['Fahrräder'], expected: 'bike' },
  { about: 'plural for a singular', words: ['Heizungen'], expected: 'heating' },
  { about: 'singular for a plural', words: ['Rechnung', 'Ordner', 'Steuer'], expected: 'tax' },
  { about: 'genitive', words: ['Vermieters'], expected: 'move' },
  { about: 'umlaut left out', words: ['Kuche', 'Gaste', 'Feier'], expected: 'party' },
  { about: 'sharp s written as ss', words: ['Lindenstrasse', 'Ausweis'], expected: 'parking' },
  { about: 'first part of a word', words: ['Klavier', 'Unterricht'], expected: 'piano' },
  {
    about: 'English plural',
    words: ['meeting rooms', 'photos', 'relaunches'],
    expected: 'website',
  },
  { about: 'English synonym', words: ['tooth', 'dentist', 'appointments'], expected: 'dentist' },
  { about: 'what the assistant said', words: ['Zitronensäure', 'Entkalker'], expected: 'coffee' },
  { about: 'conversation language', words: ['Küste', 'Urlaub', 'Fähre'], expected: 'holiday' },
  {
    about: 'one day',
    words: ['Messestand', 'Kosten'],
    from: '2026-11-23',
    to: '2026-11-23',
    expected: 'fairAgain',
  },
  { about: 'up to a day', words: ['Messestand'], to: '2026-11-02', expected: 'fair' },
  { about: 'from a day on', words: ['Heizkörper'], from: '2026-11-10', expected: 'heating' },
  { about: 'nothing said', words: ['Teleskop', 'Sternwarte', 'Okular'] },
  { about: 'nothing in the period', words: ['Drucker'], from: '2026-12-01' },
];

test('finds earlier conversations by a few words, and nothing where nothing was said', () => {
  const { store, search, talk } = setup();
  try {
    const found = new Map<string, Subject>();
    Object.entries(subjects).forEach(([name, turns], index) => {
      const day = String(index + 1).padStart(2, '0');
      const id = talk(`2026-11-${day}T09:00:00.000Z`, ...turns);
      found.set(id.replace('ses_', 'conv_'), name as Subject);
    });
    let answerable = 0;
    let inTopFive = 0;
    for (const { about, expected, ...input } of questions) {
      const { total, sections, note } = search(input);
      const top = sections.slice(0, 5).map(({ conversationId }) => found.get(conversationId));
      if (!expected) {
        expect({ about, total }).toEqual({ about, total: 0 });
        expect(note).toStartWith('Nothing found.');
        continue;
      }
      answerable++;
      if (top.includes(expected)) inTopFive++;
    }
    expect(Object.keys(subjects).length).toBeGreaterThanOrEqual(20);
    expect({ inTopFive, answerable }).toEqual({ inTopFive: 16, answerable: 16 });
  } finally {
    store.close();
  }
});

test('follows new words, changed and deleted texts and deleted conversations at once', () => {
  const { store, search, talk, say, shown } = setup();
  try {
    const id = talk('2026-11-02T09:00:00.000Z', 'Wir reden über den Balkon.');
    const titles = () => search({ words: ['Markise'] }).sections;
    expect(titles()).toEqual([]);
    say(id, 'assistant', 'Eine Markise hilft gegen die Sonne.');
    expect(titles()).toMatchObject([
      {
        conversationId: id.replace('ses_', 'conv_'),
        conversationTitle: 'Wir reden über den Balkon.',
        time: '2026-11-02T09:00:00.000Z',
        speakers: ['user', 'assistant'],
        text: 'user: Wir reden über den Balkon.\nassistant: Eine Markise hilft gegen die Sonne.',
      },
    ]);
    const list = shown(id, 'Einkaufsliste', '- Sonnensegel\n- Haken');
    expect(search({ words: ['Sonnensegel'] }).sections).toMatchObject([
      { artifactId: list.id, artifactTitle: 'Einkaufsliste', text: '- Sonnensegel\n- Haken' },
    ]);
    store.artifacts.change(list, { revision: 1, text: '- Sonnenschirm' }, { kind: 'user' });
    expect(search({ words: ['Sonnensegel'] }).total).toBe(0);
    expect(search({ words: ['Sonnenschirm'] }).total).toBe(1);
    store.deleteArtifact(store.artifacts.get(id, list.id)!, 'user');
    expect(search({ words: ['Sonnenschirm', 'Einkaufsliste'] }).total).toBe(0);
    store.conversations.remove(id);
    expect(search({ words: ['Markise', 'Balkon'] }).total).toBe(0);
  } finally {
    store.close();
  }
});

test('leaves out the question that started the search and other working folders', () => {
  const { store, search, talk, say, asking } = setup();
  try {
    say(asking, 'user', 'Vorhin ging es um das Aquarium.');
    say(asking, 'assistant', 'Das Aquarium braucht einen Filter.');
    say(asking, 'user', 'Was hatten wir zum Aquarium gesagt?');
    say(asking, 'assistant', 'Ich suche nach dem Aquarium.');
    const other = store.create('/elsewhere').id;
    say(other, 'user', 'Ein fremdes Aquarium.');
    const { sections } = search({ words: ['Aquarium'] });
    expect(sections).toMatchObject([{ currentConversation: true }]);
    expect(sections[0]!.text).not.toContain('Was hatten wir');
    // Asked from another conversation, the question is part of the past.
    const later = talk('2026-11-03T09:00:00.000Z');
    expect(search({ words: ['Aquarium'] }, later).sections[0]!.text).toContain('Was hatten wir');
  } finally {
    store.close();
  }
});

test('keeps long text reachable in sections and pages, and marks text of other senders', () => {
  const { store, search, talk, say, shown, at } = setup();
  try {
    const words = Array.from({ length: 2000 }, (_, number) => `Posten${number}`).join(' ');
    const id = talk('2026-11-02T09:00:00.000Z', words);
    at('2026-11-02T12:00:00.000Z');
    say(id, 'assistant', 'Die Liste der Posten ist lang.');
    const first = search({ words: ['Posten'] });
    expect(first.sections).toHaveLength(10);
    expect(first.total).toBeGreaterThan(10);
    const all = [...first.sections];
    for (let offset = first.nextOffset; offset !== undefined;) {
      const page = search({ words: ['Posten'], offset });
      all.push(...page.sections);
      offset = page.nextOffset;
    }
    expect(all).toHaveLength(first.total);
    const text = all.map((section) => section.text).join(' ');
    for (const word of ['Posten0', 'Posten1999', 'ist lang']) expect(text).toContain(word);
    expect(all.every((section) => section.text.length <= 920)).toBe(true);
    const paragraphs = Array.from({ length: 30 }, () => 'Der Zaun wird grün gestrichen.');
    shown(id, 'Zaun', paragraphs.join('\n\n'), 'Planer');
    const fence = search({ words: ['Zaun'] });
    expect(fence.total).toBe(2);
    expect(fence.sections[0]).toMatchObject({ sender: 'Planer', externalContent: true });
    expect(fence.sections[0]).not.toHaveProperty('speakers');
  } finally {
    store.close();
  }
});

test('refuses a search without words and a day that does not exist', () => {
  const { store, search } = setup();
  try {
    expect(() => search({ words: ['?', 'a'] })).toThrow(InputError);
    expect(() => search({ words: ['Zaun'], from: '2026-02-30' })).toThrow(InputError);
    expect(() => search({ words: ['Zaun'], to: 'gestern' })).toThrow(InputError);
  } finally {
    store.close();
  }
});

test('a later day or a long pause starts a new section, and a word without spaces is cut', () => {
  const { store, search, talk, say, shown, at } = setup();
  try {
    const id = talk('2026-11-02T09:00:00.000Z', 'Die Pumpe tropft.');
    at('2026-11-02T11:00:00.000Z');
    say(id, 'user', 'Die Pumpe läuft wieder.');
    at('2026-11-09T11:00:00.000Z');
    say(id, 'user', 'Die Pumpe ist ersetzt.');
    expect(search({ words: ['Pumpe'] }).total).toBe(3);
    const chain = `Kennwort${'x'.repeat(2000)}Ende`;
    say(id, 'assistant', chain);
    const parts = search({ words: ['Kennwort'] }).sections;
    expect(parts.length).toBeGreaterThan(0);
    const all = search({ words: ['Pumpe', 'Kennwort', `${'x'.repeat(5)}`] }).sections;
    expect(all.map(({ text }) => text).join('')).toContain('Kennwort');
    // A word of two letters is matched as a whole, not as the start of others.
    expect(search({ words: ['Pu'] }).total).toBe(0);
    // A text that holds only its title is still found by it.
    shown(id, 'Werkzeugliste', '');
    expect(search({ words: ['Werkzeugliste'] }).sections).toMatchObject([{ text: '' }]);
  } finally {
    store.close();
  }
});

test('a shown file is not searched', () => {
  const { store, search, talk } = setup();
  try {
    const id = talk('2026-11-02T09:00:00.000Z', 'Hier ist der Plan.');
    store.artifacts.create(id, {
      id: parseId('art', 'art_00000000000000000000000099'),
      title: 'Grundriss',
      text: 'Ein Grundriss mit Treppenhaus.',
      file: {
        id: parseId('upl', 'upl_00000000000000000000000099'),
        name: 'plan.pdf',
        mediaType: 'application/pdf',
        size: 10,
      },
      changedBy: { kind: 'user' },
    });
    expect(search({ words: ['Grundriss', 'Treppenhaus'] }).total).toBe(0);
  } finally {
    store.close();
  }
});

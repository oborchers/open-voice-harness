export interface Item {
  id: string;
  kind: 'user' | 'ovh' | 'tools' | 'result' | 'notice';
  text: string;
  at: string;
  image?: boolean;
  detail?: string[];
  running?: boolean;
}
export interface Conversation {
  id: string;
  title: string;
  started: string;
  total: number;
  cost: string;
  items: Item[];
}
export const callConversation = 'conv_01MA2WERKSTATT0000000000A1';
export const otherConversation = 'conv_01MA2RECHNUNGEN000000000B2';

export const seed: Conversation[] = [
  {
    id: callConversation,
    title:
      'Kannst du mir bitte einmal zusammenfassen, was für den Umzug der Werkstatt nächste Woche noch alles ansteht',
    started: 'Today, 18:07',
    total: 540,
    cost: '0.24',
    items: [
      { id: 'a1', kind: 'user', at: '18:07', text: 'Kannst du mir bitte einmal zusammenfassen, was für den Umzug der Werkstatt nächste Woche noch alles ansteht und wer sich um was kümmert?' },
      { id: 'a2', kind: 'ovh', at: '18:07', text: 'Gern. Offen sind drei Punkte: der Transporter für Dienstag, die Übergabe der alten Schlüssel und der Stromanschluss für die Drehbank. Den Transporter wollte Jana reservieren.' },
      { id: 'a3', kind: 'user', at: '18:08', text: 'Und was ist mit dem Elektriker, hat der sich schon gemeldet?' },
      { id: 'a4', kind: 'tools', at: '18:08', text: '3 tool calls', detail: ['Read inbox', 'Searched earlier conversations', 'Read calendar'] },
      { id: 'a5', kind: 'ovh', at: '18:08', text: 'Ja, er fragt nach der Absicherung für den Drehstromanschluss. Sechzehn oder zweiunddreißig Ampere?' },
      { id: 'a6', kind: 'user', at: '18:09', text: 'Zweiunddreißig. Und lass Codex bitte die roten Tests reparieren.' },
      { id: 'a7', kind: 'tools', at: '18:09', text: 'Codex is working', running: true, detail: ['Read package.json', 'bun test'] },
      { id: 'a8', kind: 'ovh', at: '18:09', text: 'Ist notiert. Codex arbeitet an den Tests, ich sage dir Bescheid, sobald sie grün sind.' },
    ],
  },
  {
    id: otherConversation,
    title: 'Welche Tests sind im Demo-Projekt gerade rot?',
    started: 'Yesterday, 16:20',
    total: 95,
    cost: '0.03',
    items: [
      { id: 'b1', kind: 'user', at: '16:20', text: 'Welche Tests sind im Demo-Projekt gerade rot?' },
      { id: 'b2', kind: 'ovh', at: '16:20', text: 'Zwei Tests schlagen fehl, beide im Modul für die Rechnungsnummern. Soll Codex sich das ansehen?' },
      { id: 'b3', kind: 'user', at: '16:21', text: 'Noch nicht. Erklär mir erst, woran es liegt.' },
      { id: 'b4', kind: 'ovh', at: '16:21', text: 'Die Nummern werden als Zahl gespeichert. Dabei geht die führende Null verloren, und der Vergleich mit dem erwarteten Text scheitert.' },
    ],
  },
  {
    id: 'conv_01MA2EINKAUF0000000000000C3',
    title: 'Einkaufsliste fürs Wochenende',
    started: 'Monday, 09:12',
    total: 40,
    cost: '0.01',
    items: [
      { id: 'c1', kind: 'user', at: '09:12', text: 'Setz bitte Kaffee und Haferflocken auf die Liste.' },
      { id: 'c2', kind: 'ovh', at: '09:12', text: 'Beides steht drauf.' },
    ],
  },
];

export const inbox = [
  { id: 'n1', unread: true, from: 'Werkstattkalender', at: '18:07', text: 'Der Elektriker fragt, ob ein Drehstromanschluss mit 16 oder 32 Ampere gebraucht wird.' },
  { id: 'n2', unread: true, from: 'Werkstattkalender', at: '17:40', text: 'Die Lieferung der Werkbank verschiebt sich auf Mittwoch zwischen 10 und 12 Uhr.' },
  { id: 'n3', unread: false, from: 'Codex', at: '16:02', text: 'Der Testlauf ist abgeschlossen. Zwei Tests im Modul Rechnungsnummern schlagen fehl.' },
  { id: 'n4', unread: false, from: 'Werkstattkalender', at: 'Yesterday', text: 'Der Transporter ist für Dienstag, 8 Uhr, bestätigt.' },
];

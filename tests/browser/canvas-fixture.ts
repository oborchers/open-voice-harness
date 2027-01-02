import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
const options = (first: string, second: string) => [
  { id: 'A', label: first },
  { id: 'B', label: second },
];
const startPage = { key: 'site', edition: '1', title: 'Start page' };

/** Invented questions of invented agents, in the order they arrive. */
const questions = (draft: string): object[] => [
  {
    key: 'tiles',
    form: 'choice',
    question: 'Which floor tiles do we order?',
    sender: 'kitchen-agent',
    topic: 'Kitchen renovation',
    context: 'Both fit the budget. The delivery date differs.',
    options: [
      { id: 'A', label: 'Grey', detail: 'In stock' },
      { id: 'B', label: 'White', detail: 'Two weeks longer' },
    ],
    recommendation: 'A, because it is in stock.',
    recommended: 'A',
    area: 'Private',
    deadline: '2030-06-01T09:00:00.000Z',
  },
  {
    key: 'invitation',
    form: 'approval',
    question: 'Send the invitation to the team?',
    sender: 'office-agent',
    options: options('Send it', 'Do not send'),
    approval: {
      action: 'Send this mail',
      account: 'office@example.test',
      recipients: ['team@example.test'],
      subject: 'Summer party',
      text: 'Hello all,\nthe summer party is on Friday at five. Bring a friend.\nSee you there.',
    },
    deadline: '2030-07-01T15:00:00.000Z',
  },
  {
    key: 'headline',
    form: 'choice',
    question: 'Which headline goes on the start page?',
    sender: 'website-agent',
    options: options('First', 'Second'),
    refs: [draft],
    series: startPage,
  },
  {
    key: 'picture',
    form: 'choice',
    question: 'Which picture goes on the start page?',
    sender: 'website-agent',
    options: options('First', 'Second'),
    series: startPage,
  },
];

async function call(url: string, path: string, method = 'GET', body?: object) {
  const response = await fetch(new URL(path, url), {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as Record<string, unknown>;
}

/** Puts the questions on the server as their senders do, with the draft that one points to. */
export async function askQuestions(url: string): Promise<void> {
  const { session } = (await call(url, '/v1/session')) as { session: { conversationId: string } };
  const draft = await call(url, '/v1/artifacts', 'POST', {
    conversation_id: session.conversationId,
    title: 'Two headlines',
    text: '- **A** Fresh bread every morning\n- **B** Your bakery around the corner',
  });
  for (const question of questions(draft['id'] as string)) {
    await call(url, '/v1/decisions', 'POST', question);
    // The list orders by the time of arrival, so no two arrive in the same millisecond.
    await Bun.sleep(2);
  }
}

/** An invented morning briefing that names one of the questions. */
export async function putBriefing(url: string, edition = '2027-01-02') {
  const issue = { series: 'morning-brief', edition };
  await call(url, '/v1/documents', 'POST', {
    ...issue,
    title: 'Morning briefing',
    text: '## Today\n\n- The tiler starts at nine.\n- The paint arrives after noon.',
    refs: ['tiles'],
    sender: 'chief-agent',
  });
  return issue;
}

/** The sender takes its briefing away again. */
export async function finishBriefing(url: string, issue: { series: string; edition: string }) {
  const found = await call(url, `/v1/documents?series=${issue.series}`);
  const [sheet] = found['documents'] as { id: string }[];
  await call(url, `/v1/documents/${sheet!.id}/finish`, 'POST', issue);
}

const topics = [
  ['Business', 'Trade fair'],
  ['Business', 'Newsletter'],
  ['Private', 'Garden'],
  ['Private', 'Kitchen renovation'],
] as const;

const paragraph =
  'The offer names the stand, the furniture and the power supply, and it holds until Friday. ';

/** A long day: forty open questions in two areas, the first of them with a very long text. */
export async function askMany(url: string, count = 40): Promise<void> {
  for (let n = 1; n <= count; n++) {
    const [area, topic] = topics[n % topics.length]!;
    await call(url, '/v1/decisions', 'POST', {
      key: `many-${n}`,
      form: 'choice',
      question: `Invented question number ${n}?`,
      sender: 'planning-agent',
      area,
      topic,
      options: options('Yes', 'No'),
      ...(n === 1
        ? {
            context: Array.from({ length: 40 }, () => paragraph.repeat(3)).join('\n\n'),
            deadline: '2030-01-01T09:00:00.000Z',
          }
        : {}),
    });
    await Bun.sleep(2);
  }
}

/** A one-page PDF with a few lines, as small as a PDF can be. */
function pdf(title: string, lines: string[]): Buffer {
  const text = [title, ...lines]
    .map((line, at) => `BT /F1 ${at ? 22 : 34} Tf 60 ${760 - at * 44} Td (${line}) Tj ET`)
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, at) => {
    const offset = body.length;
    body += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n `).join('\n');
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}\n`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF`;
  return Buffer.from(body + xref + trailer);
}

const crc = (bytes: Buffer) => Bun.hash.crc32(bytes) >>> 0;

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc(body));
  return Buffer.concat([head, body, check]);
}

/** An invented picture: a sky, a hill and a sun, drawn pixel by pixel. */
function picture(sky: number[], land: number[], sun: number[]): Buffer {
  const width = 640;
  const height = 420;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const hill = y > 290 + 40 * Math.sin(x / 90);
      const disc = (x - 470) ** 2 + (y - 130) ** 2 < 70 ** 2;
      const colour = hill ? land : disc ? sun : sky;
      rows.set(colour, y * (width * 3 + 1) + 1 + x * 3);
    }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const webPage = (title: string, colour: string) =>
  Buffer.from(`<!doctype html><body style="margin:0;font:28px system-ui;background:#fff;color:#111">
<header style="background:${colour};color:#fff;padding:56px 64px"><h1 style="font-size:64px;margin:0">${title}</h1><p>Fresh bread every morning, from six.</p></header>
<main style="display:grid;grid-template-columns:1fr 1fr;gap:32px;padding:48px 64px"><section><h2>Opening hours</h2><p>Monday to Friday, 6 to 18 h.</p></section><section><h2>Order ahead</h2><p>Call us the day before.</p></section></main>`);

async function store(url: string, name: string, type: string, bytes: Buffer): Promise<string> {
  const ticket = await call(url, '/v1/files', 'POST', {
    basis: true,
    name,
    media_type: type,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  await fetch(ticket['upload_url'] as string, { method: 'POST', body: new Uint8Array(bytes) });
  return ticket['file_id'] as string;
}

const table = `| Fair | Stand | Visitors | Travel |
| --- | --- | --- | --- |
| Cologne | 1,900 | 40,000 | 2 h |
| Hanover | 1,100 | 18,000 | 3 h |
| Leipzig | open | new | 1 h |`;

/** A question with each kind of thing to look at, sheets to read and texts of conversations. */
export async function askRich(url: string): Promise<void> {
  const { session } = (await call(url, '/v1/session')) as { session: { conversationId: string } };
  const offer = await store(
    url,
    'stand-offer.pdf',
    'application/pdf',
    pdf('Offer for stand 4.12', [
      'Hall 4, twelve square metres',
      'Furniture and power included',
      'Total 1,900 euros',
      'Valid until Friday',
    ]),
  );
  const lake = await store(
    url,
    'lake.png',
    'image/png',
    picture([157, 184, 201], [79, 122, 99], [255, 214, 150]),
  );
  const house = await store(
    url,
    'house.png',
    'image/png',
    picture([201, 183, 157], [63, 106, 138], [250, 238, 210]),
  );
  const startA = await store(
    url,
    'start-a.html',
    'text/html',
    webPage('Bread from next door', '#4a4fb0'),
  );
  const startB = await store(url, 'start-b.html', 'text/html', webPage('Your bakery', '#c9573f'));
  const ask = async (question: Record<string, unknown>) => {
    await call(url, '/v1/decisions', 'POST', { sender: 'planning-agent', ...question });
    await Bun.sleep(2);
  };
  const two = (first: string, second: string, refs: (string | undefined)[] = []) => [
    { id: 'A', label: first, ...(refs[0] && { ref: refs[0] }) },
    { id: 'B', label: second, ...(refs[1] && { ref: refs[1] }) },
  ];
  const business = (topic: string) => ({ area: 'Business', topic });
  const home = (topic: string) => ({ area: 'Private', topic });
  await ask({
    key: 'stand',
    ...business('Trade fair'),
    question:
      'The stand in hall four costs 1,900 euros and has to be booked by Friday. Do we take it?',
    options: two('Book it', 'Do not book'),
    recommended: 'A',
    recommendation: 'Book it: the place is better than last year.',
    refs: [offer],
    deadline: '2030-01-08T09:00:00.000Z',
  });
  await ask({
    key: 'start-page',
    ...business('Website'),
    question: 'Which start page do we take?',
    options: two('Draft A', 'Draft B', [startA, startB]),
    recommended: 'A',
  });
  await ask({
    key: 'fairs',
    ...business('Trade fair'),
    question: 'Which fairs do we visit next year?',
    options: two('Cologne and Leipzig', 'Hanover only'),
    context: table,
  });
  await ask({
    key: 'newsletter',
    ...business('Newsletter'),
    question: 'Send the newsletter on Monday?',
    form: 'approval',
    options: two('Send it', 'Do not send yet'),
    approval: {
      action: 'Send this mail',
      account: 'news@example.test',
      recipients: ['all readers'],
      subject: 'We are in hall four',
      text: 'Good morning,\n\nin March we show our new bread for the first time. Come by, the coffee is ready.\n\nIf you would like a time, just answer this mail.',
    },
  });
  await ask({
    key: 'quote',
    ...business('Quotes'),
    question: 'Release the quote for the town hall catering?',
    options: two('Release', 'Change it'),
    details: [
      { label: 'Guests', value: '120' },
      { label: 'Price', value: '2,340 euros' },
      { label: 'Margin', value: '31 percent' },
      { label: 'Due', value: 'Thursday' },
    ],
  });
  await ask({
    key: 'hotel',
    ...home('Holiday'),
    question: 'Hotel by the lake or the holiday house?',
    options: two('Holiday house', 'Hotel', [house, lake]),
    recommended: 'A',
    recommendation: 'The house is 300 euros cheaper.',
  });
  await ask({
    key: 'painter',
    ...home('Shed'),
    question: 'The painter has time on the 12th. Confirm?',
    options: two('Confirm', 'Later'),
  });
  await ask({
    key: 'heating',
    ...home('Heating'),
    question: 'Have the heating serviced this month?',
    options: two('Yes', 'No'),
    recommendation: 'Yes, the last service was fourteen months ago.',
  });
  for (const [series, topic, area, title, text] of [
    [
      'accounts',
      'Accounts',
      'Business',
      'Monthly overview',
      '## January\n\n- All receipts are in but two.\n- The roofer is paid.\n- The tax office asks for the car log.',
    ],
    [
      'garden',
      'Garden',
      'Private',
      'Planting plan',
      '## Spring\n\n1. Tomatoes along the south wall.\n2. Beans behind the shed.\n3. A second water butt.',
    ],
  ]) {
    await call(url, '/v1/documents', 'POST', {
      series,
      topic,
      area,
      title,
      text,
      sender: 'chief-agent',
    });
    await Bun.sleep(2);
  }
  for (const [topic, title, text] of [
    [
      'Trade fair',
      'Comparison of the fairs',
      `Three fairs fit. Cologne brings the most visitors.\n\n${table}`,
    ],
    [
      'Trade fair',
      'Last year in numbers',
      '### Cologne\n\n412 visitors at the stand, 38 orders, 9 new shops.',
    ],
    [
      'Trade fair',
      'Packing list for the stand',
      '- Banner\n- Tasting plates\n- Card reader\n- Extension cable',
    ],
    ['Trade fair', 'Travel options', 'Train on Monday at 7:12, back on Thursday.'],
    ['Trade fair', 'Notes from the call', 'The organiser offers a corner stand from February.'],
    [
      'Website',
      'Text for the start page',
      '**Bread from next door.** Baked at night, on your table in the morning.',
    ],
    ['Holiday', 'Packing list', '- Swimming things\n- Chargers\n- Passports\n- Dog lead'],
    ['Holiday', 'Route', 'Saturday: ferry at 10. Sunday: the lake.'],
    [
      'Heating',
      'Service report 2026',
      'Burner cleaned, one valve replaced. Next service within a year.',
    ],
  ]) {
    await call(url, '/v1/artifacts', 'POST', {
      conversation_id: session.conversationId,
      title,
      text,
      topic,
    });
    await Bun.sleep(2);
  }
}

/** Seventeen invented topics in three areas, as a working week leaves them. */
const week = {
  Business: ['Trade fair', 'Newsletter', 'Quotes', 'Accounts', 'Website', 'Hiring'],
  Private: ['Roof', 'Garden', 'Heating', 'Kitchen', 'Shed', 'Windows'],
  Family: ['Holiday', 'School', 'Party', 'Car', 'Insurance'],
};

const sentences = [
  'The stand in hall four costs 1,900 euros and has to be booked by Friday. Do we take it, or do we wait for the corner stand that may become free in February?',
  'Which colour should the hall get, warm white or light grey?',
  'The roofer sent the final invoice of 4,380 euros. Two positions differ from the offer: the gutter is listed twice and the scaffold has one week more than agreed. Should I pay the part that matches the offer now and ask about the rest, or hold the whole invoice until both positions are explained? The discount of two percent ends on Thursday.',
  'Hotel by the lake or the holiday house? The house is 300 euros cheaper, but it is twelve minutes from the water and has no breakfast.',
  'The newsletter is ready and goes to all 1,200 readers. Should it go out on Monday morning as planned, or later in the week when the new price list is online?',
];

/** Eighteen long questions in seventeen topics: nearly every topic holds one. */
export async function askWeek(url: string): Promise<void> {
  const attached = await store(
    url,
    'roof-invoice.pdf',
    'application/pdf',
    pdf('Invoice of the roofer', [
      'Scaffold, two weeks',
      'Gutter, listed twice',
      'Total 4,380 euros',
    ]),
  );
  const places = Object.entries(week).flatMap(([area, names]) =>
    names.map((topic) => ({ area, topic })),
  );
  for (const [n, place] of [...places, places[0]!].entries()) {
    await call(url, '/v1/decisions', 'POST', {
      key: `week-${n}`,
      question: sentences[n % sentences.length],
      sender: 'planning-agent',
      options: options('Yes', 'No'),
      recommendation: 'The first, as planned.',
      recommended: 'A',
      ...(n === 6 && { refs: [attached] }),
      ...place,
    });
    await Bun.sleep(2);
  }
}

/** A question that is more urgent than everything else and arrives later. */
export async function askUrgent(url: string): Promise<void> {
  await call(url, '/v1/decisions', 'POST', {
    key: 'urgent',
    form: 'action',
    question: 'Please sign the urgent form.',
    sender: 'office-agent',
    deadline: '2029-01-01T09:00:00.000Z',
  });
}

const prose =
  'Should the garden fence along the north side be replaced this spring with larch boards, given that three posts are rotten and whether the neighbours, the caretaker and the two other households on the ground floor should be told about it before the first delivery arrives at the gate, and who of us stays at home to take the boards in';

/** One invented question for each of the three sizes, the longest of 330 characters. */
export const sized = [60, 150, 330].map((length) => `${prose.slice(0, length - 1)}?`);

export async function askSized(url: string): Promise<void> {
  for (const [at, question] of sized.entries()) {
    await call(url, '/v1/decisions', 'POST', {
      key: `size-${at}`,
      question,
      sender: 'house-agent',
    });
    // The stack follows the time of arrival.
    await Bun.sleep(2);
  }
}

/** The sender uploads a file for the folder, without a conversation and without a browser. */
async function upload(url: string, name: string, text: string): Promise<string> {
  const bytes = Buffer.from(text);
  const ticket = await call(url, '/v1/files', 'POST', {
    basis: true,
    name,
    media_type: 'text/html',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  await fetch(ticket['upload_url'] as string, { method: 'POST', body: bytes });
  return ticket['file_id'] as string;
}

const draft = (title: string, colour: string) =>
  `<!doctype html><body style="margin:0;font:18px system-ui;background:${colour};color:#111;padding:24px">
<h1>${title}</h1><p>Fresh bread every morning, from six.</p><p>Around the corner since spring.</p>`;

/** A question with two drafts to lay side by side and a sheet of the same topic, then one more. */
export async function askDrafts(url: string): Promise<void> {
  const first = await upload(url, 'draft-a.html', draft('Draft A', '#f4ead2'));
  const second = await upload(url, 'draft-b.html', draft('Draft B', '#dbe7f3'));
  const layout = await upload(url, 'layout.html', draft('Layout', '#e6f0e0'));
  await call(url, '/v1/documents', 'POST', {
    series: 'notes',
    title: 'Notes on the start page',
    text: 'The photo of the shop window arrives on Friday.',
    refs: [layout],
    topic: 'Start page',
    sender: 'website-agent',
  });
  await call(url, '/v1/decisions', 'POST', {
    key: 'start-page',
    question: 'Which draft goes on the start page?',
    sender: 'website-agent',
    topic: 'Start page',
    options: [
      { id: 'A', label: 'Draft A', ref: first },
      { id: 'B', label: 'Draft B', ref: second },
    ],
    details: [
      { label: 'Goes live', value: 'Monday, 11 January' },
      { label: 'Pages', value: 'Start page only' },
      { label: 'Cost', value: 'None' },
      { label: 'Taken back', value: 'Any time' },
    ],
  });
  await Bun.sleep(2);
  await call(url, '/v1/decisions', 'POST', {
    key: 'oven',
    question: 'Do we service the oven in January?',
    sender: 'house-agent',
    options: options('Yes', 'No'),
  });
}

/** The answers that reached the log, as a sender reads them. */
export async function answersRead(url: string): Promise<{ kind: string }[]> {
  const { entries } = await call(url, '/v1/decisions/entries?after=0');
  return entries as { kind: string }[];
}

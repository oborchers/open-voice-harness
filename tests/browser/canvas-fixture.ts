import { createHash } from 'node:crypto';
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

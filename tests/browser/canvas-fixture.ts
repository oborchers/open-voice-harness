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

/** The answers that reached the log, as a sender reads them. */
export async function answersRead(url: string): Promise<{ kind: string }[]> {
  const { entries } = await call(url, '/v1/decisions/entries?after=0');
  return entries as { kind: string }[];
}

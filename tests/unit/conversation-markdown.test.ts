import { expect, test } from 'bun:test';
import type { Conversation, TranscriptEntry } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import {
  conversationFilename,
  conversationMarkdown,
} from '../../apps/web/state/conversation-markdown';
import { conversationId, entry, session } from './web-fakes';

const conversation: Conversation = {
  id: conversationId(1),
  sessionId: parseId('ses', session(1)),
  title: 'Äußere *Notizen*',
  createdAt: '2026-12-14T08:30:00Z',
  lastActivityAt: '2026-12-15T08:30:00Z',
};

test('Markdown exports corrected sentence boundaries without changing stored fragments', () => {
  const fragment = (
    sequence: number,
    role: 'user' | 'assistant',
    text: string,
    startMs: number,
  ) => ({
    ...entry(1, sequence, role, text),
    providerTiming: { startMs, endMs: startMs + 200 },
  });
  const entries = [
    fragment(1, 'user', 'Hello', 1000),
    fragment(2, 'assistant', 'Welcome.', 1000),
    fragment(3, 'user', '. Could', 4200),
    fragment(4, 'user', ' you read this?', 4400),
  ];
  const saved = conversationMarkdown(conversation, entries);
  expect(saved).toContain('~~~\nHello.\n~~~');
  expect(saved).toContain('~~~\nCould you read this?\n~~~');
  expect(saved).not.toContain('. Could');
  expect(entries[0]!.text).toBe('Hello');
  expect(entries[2]!.text).toBe('. Could');
});

test('Markdown keeps literal text, orders entries and distinguishes playback uncertainty from a missing file', () => {
  const first = '  Grüße aus Köln\n\n```ts\nconst größe = "München";\n```\n~~~\n';
  const timed = {
    responseId: 'reused',
    providerGen: 1,
  };
  const location = '/local/notes';
  const entries: TranscriptEntry[] = [
    { ...entry(1, 150, 'assistant', 'blau'), ...timed, hearing: 'interrupted' },
    entry(1, 14, 'user', first),
    { ...entry(1, 100, 'assistant', 'Kornblumen'), ...timed },
    {
      ...entry(1, 200, 'assistant', 'Another call.'),
      ...timed,
      providerGen: 2,
    },
    {
      ...entry(1, 220, 'agent', ''),
      toolEvent: {
        kind: 'tool_result',
        tool: 'read_notes',
        state: 'completed',
        detail: 'Details from the saved result.',
        callId: parseId('call', `call_${'0'.repeat(26)}`),
      },
    },
    { ...entry(1, 230, 'agent', 'Internal delivery copy.'), toolDelivery: true },
    {
      ...entry(1, 235, 'user', ''),
      attachments: [
        { kind: 'file', reference: location, name: 'Änderungen.txt', availability: 'missing' },
        { kind: 'image', reference: 'legacy:picture' },
      ],
    },
  ];
  const saved = conversationMarkdown(conversation, entries);
  expect(saved).toStartWith('# Äußere \\*Notizen\\*\n');
  expect(saved).toContain(`~~~~\n${first}~~~~`);
  expect(saved).toContain('~~~\nKornblumenblau\n~~~');
  expect(saved).toContain('> Playback interrupted.');
  expect(saved).not.toContain('Full playback was not confirmed');
  expect(saved).toContain('Details from the saved result.');
  expect(saved).toContain('Call: ` call_');
  expect(saved).toContain(`Änderungen.txt (file) \` ${location} \` (file unavailable)`);
  expect(saved).toContain('Attachment: image ` legacy:picture `\n');
  expect(saved).not.toContain('Internal delivery copy.');
  expect(saved).not.toContain(conversation.sessionId);
  const markers = [
    first,
    'Kornblumenblau',
    'Another call.',
    'Details from the saved result.',
    location,
  ];
  expect(markers.map((value) => saved.indexOf(value))).toEqual(
    markers.map((value) => saved.indexOf(value)).sort((a, b) => a - b),
  );
});

test('Markdown names a loaded skill with its short description, also for a direct read', () => {
  const skill = { name: 'packing-list', summary: 'Lists every box.' };
  const saved = conversationMarkdown(conversation, [
    {
      ...entry(1, 1, 'agent', ''),
      toolEvent: { kind: 'tool_result', tool: 'read', state: 'completed', skill },
    },
  ]);
  expect(saved).toContain('Tool result: read (Done)');
  expect(saved).toContain('Skill: packing-list. Lists every box.');
});

test('empty conversations have a readable fallback and filenames retain their conversation identity', () => {
  const untitled = { ...conversation, title: ' ' };
  expect(conversationMarkdown(untitled, [])).toStartWith('# Untitled conversation\n');
  expect(conversationMarkdown(untitled, [])).toEndWith('No transcript entries were stored.\n');
  expect(conversationFilename(untitled)).toBe(`Untitled conversation-${conversation.id}.md`);
  expect(conversationFilename({ ...conversation, title: 'Übersicht / Woche?' })).toBe(
    `Übersicht _ Woche_-${conversation.id}.md`,
  );
});

test('adjacent voice fragments keep spoken word order and both stored timestamps', () => {
  const entries = [
    {
      ...entry(1, 1, 'user', ' Welt'),
      inputId: 'utterance',
      providerTiming: { startMs: 200, endMs: 300 },
    },
    {
      ...entry(1, 2, 'user', 'Hallo'),
      inputId: 'utterance',
      time: '2026-12-12T13:00:01.000Z',
      providerTiming: { startMs: 100, endMs: 199 },
    },
  ];
  expect(conversationMarkdown(conversation, entries)).toContain(
    '## User · 2026-12-12T13:00:00.000Z to 2026-12-12T13:00:01.000Z\n\n~~~\nHallo Welt\n~~~',
  );
});

test('Markdown exports a message with files with its sender, text and file references', () => {
  const picture = `/v1/conversations/${conversationId(1)}/attachments/upl_${'1'.repeat(26)}`;
  const report = picture.replace(/1+$/, '2'.repeat(26));
  const saved = conversationMarkdown(
    {
      id: conversationId(1),
      title: 'Files',
      createdAt: '2026-12-23T10:00:00.000Z',
    } as Conversation,
    [
      {
        ...entry(1, 1, 'agent', 'The chart and its report.'),
        sender: 'report-agent',
        attachments: [
          { kind: 'image', reference: picture, name: 'chart.png' },
          { kind: 'file', reference: report, name: 'report.pdf' },
        ],
      },
    ],
  );
  expect(saved).toContain('## Agent (report-agent) · ');
  expect(saved).toContain('The chart and its report.');
  expect(saved).toContain(`Attachment: chart.png (image) \` ${picture} \``);
  expect(saved).toContain(`Attachment: report.pdf (file) \` ${report} \``);
});

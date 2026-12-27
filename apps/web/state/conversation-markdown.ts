import { voiceBlocks, voiceBlockText } from '@ovh/core/contracts';
import type { Conversation, TranscriptEntry } from '@ovh/core/contracts';
import { toolStates } from './tool-groups';

const speakers = { user: 'User', assistant: 'Assistant', agent: 'Agent' };
const toolKinds = {
  tool_call: 'Tool call',
  tool_result: 'Tool result',
  task_reply: 'Task reply',
  agent_call: 'Agent call',
  agent_result: 'Agent result',
};

function line(value: string): string {
  return value.replace(/[\r\n]+/gu, ' ').replace(/[\\`*_[\]<>#&~]/gu, '\\$&');
}

function delimiter(value: string, runs: RegExp, mark: string, minimum: number): string {
  let length = minimum;
  for (const [run] of value.matchAll(runs)) length = Math.max(length, run.length + 1);
  return mark.repeat(length);
}

function literal(value: string): string {
  const fence = delimiter(value, /~+/gu, '~', 3);
  return `${fence}\n${value}${value.endsWith('\n') ? '' : '\n'}${fence}`;
}

function reference(value: string): string {
  const fence = delimiter(value, /`+/gu, '`', 1);
  return `${fence} ${value.replace(/[\r\n]+/gu, ' ')} ${fence}`;
}

function conversationTitle(conversation: Conversation): string {
  return conversation.title.trim() || 'Untitled conversation';
}

export function conversationFilename(conversation: Conversation): string {
  const title = Array.from(conversationTitle(conversation).replace(/[<>:"/\\|?*\p{Cc}]/gu, '_'))
    .slice(0, 40)
    .join('')
    .replace(/[. ]+$/u, '');
  return `${title || 'Conversation'}-${conversation.id}.md`;
}

function toolDetails(entry: TranscriptEntry): string[] {
  const event = entry.toolEvent;
  // The entry's own words say that a text was deleted.
  if (!event || event.artifactDeleted) return [];
  const description = [event.tool, event.title, event.source].filter(Boolean).join(' · ');
  const details = [`${toolKinds[event.kind]}: ${line(description)} (${toolStates[event.state]})`];
  if (event.skill) details.push(`Skill: ${line(event.skill.name)}. ${line(event.skill.summary)}`);
  if (event.callId) details.push(`Call: ${reference(event.callId)}`);
  if (entry.taskId) details.push(`Task: ${reference(entry.taskId)}`);
  if (event.detail && event.detail !== entry.text) details.push(literal(event.detail));
  return details;
}

/** Join adjacent fragments of one voice contribution. Keep intervening entries in sequence. */
function contributions(entries: TranscriptEntry[]): TranscriptEntry[][] {
  const speech = voiceBlocks(entries);
  const projected = new Map<number, TranscriptEntry>();
  for (const block of new Set(speech.values()))
    for (const fragment of block) projected.set(fragment.sequence, fragment);
  const groups: TranscriptEntry[][] = [];
  for (const entry of entries) {
    const group = groups.at(-1);
    const block = speech.get(entry.sequence);
    const fragment = projected.get(entry.sequence) ?? entry;
    if (group && block && block === speech.get(group[0]!.sequence)) group.push(fragment);
    else groups.push([fragment]);
  }
  return groups;
}

function attachmentDetails(entry: TranscriptEntry): string[] {
  return (entry.attachments ?? []).map(
    ({ kind, name, reference: location, availability, availabilityIssue, problem }) => {
      if (problem) return line(problem);
      const label = name ? `${line(name)} (${kind})` : kind;
      const status = {
        available: '',
        missing: ' (file unavailable)',
        forbidden: ' (file access denied)',
        unavailable: ' (file status temporarily unavailable)',
      }[availability ?? availabilityIssue ?? 'available'];
      return `Attachment: ${label} ${reference(location)}${status}`;
    },
  );
}

function playback(contribution: TranscriptEntry[]): string {
  const first = contribution[0]!;
  if (first.role === 'user' || first.toolEvent) return '';
  if (contribution.some(({ hearing }) => hearing === 'interrupted'))
    return '> Playback interrupted. Some of the text may not have been heard.';
  return '';
}

function renderContribution(contribution: TranscriptEntry[]): string {
  const first = contribution[0]!;
  const last = contribution.at(-1)!;
  const time = first.time === last.time ? first.time : `${first.time} to ${last.time}`;
  const sender = first.sender ? ` (${line(first.sender)})` : '';
  const heading = `## ${speakers[first.role]}${sender} · ${time}`;
  const ordered = contribution.every((entry) => entry.providerTiming)
    ? [...contribution].sort((a, b) => a.providerTiming!.startMs - b.providerTiming!.startMs)
    : contribution;
  const text = voiceBlockText(ordered);
  const attachments = contribution.flatMap(attachmentDetails);
  const missing = !text && !first.toolEvent && !attachments.length;
  return [
    heading,
    first.topic ? `Topic: ${line(first.topic)}` : '',
    first.context ? `Context: ${line(first.context)}` : '',
    text ? literal(text) : '',
    ...toolDetails(first),
    ...attachments,
    playback(contribution),
    missing ? '> No text was stored for this contribution.' : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function conversationMarkdown(
  conversation: Conversation,
  entries: readonly TranscriptEntry[],
): string {
  // Delivery copies duplicate tool results. The transcript's sequence is global,
  // so jumps can belong to other conversations and do not indicate missing text.
  const ordered = entries
    .filter((entry) => !entry.toolDelivery)
    .sort((a, b) => a.sequence - b.sequence);
  const sections = contributions(ordered).map(renderContribution);
  return (
    [
      `# ${line(conversationTitle(conversation))}`,
      `Conversation: ${reference(conversation.id)}`,
      `Created: ${conversation.createdAt}`,
      'This file contains the stored transcript and references to separate attachment files.',
      ...(sections.length ? sections : ['No transcript entries were stored.']),
    ].join('\n\n') + '\n'
  );
}

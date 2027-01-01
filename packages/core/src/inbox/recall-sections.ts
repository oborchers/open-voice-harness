import { voiceBlocks } from '../contracts';
import type { Artifact, RecallSection, TranscriptEntry } from '../contracts';
import { contributions } from '../conversation';

const sectionLength = 900;
/** Words said further apart start a new section, so its time says when they were said. */
const pauseMs = 60 * 60_000;

/** The index folds case and diacritics itself, but not ß. */
export function fold(text: string): string {
  return text.normalize('NFC').toLowerCase().replaceAll('ß', 'ss');
}

const compact = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** Bounded pieces that break between words. Nothing is left out. */
function pieces(text: string): string[] {
  const found: string[] = [];
  let rest = Array.from(text);
  while (rest.length > sectionLength) {
    const space = rest.lastIndexOf(' ', sectionLength);
    const end = space > sectionLength / 2 ? space : sectionLength;
    found.push(rest.slice(0, end).join('').trim());
    rest = rest.slice(end);
  }
  const last = rest.join('').trim();
  if (last) found.push(last);
  return found;
}

interface Said {
  speaker: 'user' | 'assistant';
  time: string;
  text: string;
}

function said(entries: readonly TranscriptEntry[]): Said[] {
  const visible = entries.filter(({ toolDelivery }) => !toolDelivery);
  const found: Said[] = [];
  for (const value of contributions(visible, voiceBlocks(visible))) {
    if (typeof value === 'number') continue;
    const { role, time } = value.entry;
    const text = compact(value.text);
    if (text && role !== 'agent') found.push({ speaker: role, time, text });
  }
  return found;
}

/** A later day or a long pause: one section could not say when both were said. */
function apart(previous: Said, next: Said): boolean {
  const [from, to] = [new Date(previous.time), new Date(next.time)];
  return from.toDateString() !== to.toDateString() || to.getTime() - from.getTime() > pauseMs;
}

function section(parts: readonly Said[], title: string): RecallSection {
  return {
    search: fold([title, ...parts.map(({ text }) => text)].join('\n')),
    time: parts[0]!.time,
    text: parts.map(({ speaker, text }) => `${speaker}: ${text}`).join('\n'),
    speakers: [...new Set(parts.map(({ speaker }) => speaker))],
  };
}

/**
 * What was said in a conversation, in sections. With `asking` the newest words of the user and
 * everything after them stay out: they are the question that started this search.
 */
export function conversationSections(
  entries: readonly TranscriptEntry[],
  { title, asking }: { title: string; asking: boolean },
): RecallSection[] {
  let all = said(entries);
  const question = asking ? all.map(({ speaker }) => speaker).lastIndexOf('user') : -1;
  if (question >= 0) all = all.slice(0, question);
  const sections: RecallSection[] = [];
  let parts: Said[] = [];
  let length = 0;
  const close = () => {
    if (parts.length) sections.push(section(parts, sections.length ? '' : title));
    parts = [];
    length = 0;
  };
  for (const contribution of all)
    for (const text of pieces(contribution.text)) {
      const previous = parts.at(-1);
      if (previous && (length + text.length > sectionLength || apart(previous, contribution)))
        close();
      parts.push({ ...contribution, text });
      length += text.length;
    }
  close();
  return sections;
}

/** A shown text in sections. A file is left out, because files are not searched. */
export function artifactSections({ id, data }: Artifact): RecallSection[] {
  if (data.file) return [];
  const { title, updatedAt, received } = data;
  const paragraphs = data.text.split(/\n\s*\n/u).flatMap((paragraph) => pieces(paragraph.trim()));
  const texts: string[] = [];
  for (const paragraph of paragraphs) {
    const joined = texts.length ? `${texts.at(-1)}\n\n${paragraph}` : paragraph;
    if (texts.length && joined.length <= sectionLength) texts[texts.length - 1] = joined;
    else texts.push(paragraph);
  }
  return (texts.length ? texts : ['']).map((text) => ({
    search: fold(`${title}\n${text}`),
    time: updatedAt,
    text,
    speakers: [],
    artifactId: id,
    artifactTitle: title,
    ...(received ? { sender: received.sender } : {}),
  }));
}

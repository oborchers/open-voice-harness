import type { AttachmentPolicy } from '@ovh/core/contracts';

/** A file waiting in the input row. The key makes a repeated upload harmless. */
export interface DraftFile {
  key: string;
  file: Blob;
  name: string;
  mediaType: string;
  /** Set for images. */
  preview?: { url: string; release: () => void };
}
const byExtension: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  json: 'application/json',
  txt: 'text/plain',
  pdf: 'application/pdf',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};
/** What browsers call M4A, which the server knows as audio/mp4. */
const m4a = 'audio/x-m4a';

/** Browsers leave the type of many files empty. */
export function mediaTypeOf(name: string, declared: string): string {
  const extension = name.split('.').at(-1)!.toLowerCase();
  const known = byExtension[extension];
  if (known) return known;
  return declared === m4a ? 'audio/mp4' : declared || 'application/octet-stream';
}
/** The types a file picker offers. Some offer M4A only under the browser's own name for it. */
export function pickerTypes({ mediaTypes }: AttachmentPolicy): string {
  const offered = mediaTypes!.includes('audio/mp4') ? [...mediaTypes!, m4a] : mediaTypes!;
  return offered.join(',');
}
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`;
  return `${Number((kilobytes / 1024).toFixed(1))} MB`;
}
function refusal(file: File, policy: AttachmentPolicy): string | undefined {
  if (!file.size) return `${file.name} is empty.`;
  if (file.size > policy.maxBytes!)
    return `${file.name} is too large. The limit is ${fileSize(policy.maxBytes!)}.`;
  if (!policy.mediaTypes!.includes(mediaTypeOf(file.name, file.type)))
    return `${file.name} has a file type that is not allowed.`;
  return undefined;
}
/** Applies the server's limits before anything is read or sent. */
export function admit(
  files: readonly File[],
  policy: AttachmentPolicy,
  present: number,
): { accepted: File[]; problem?: string } {
  const accepted: File[] = [];
  let problem: string | undefined;
  for (const file of files) {
    const reason =
      present + accepted.length >= policy.maxPerMessage!
        ? `Only ${policy.maxPerMessage} files fit in one message.`
        : refusal(file, policy);
    if (reason) problem = reason;
    else accepted.push(file);
  }
  return { accepted, ...(problem ? { problem } : {}) };
}

import { allowsMediaType, textMediaType, wellFormedMediaType } from '@ovh/core/contracts';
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
  heic: 'image/heic',
  heif: 'image/heif',
  mov: 'video/quicktime',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
/** What browsers call M4A, which the server knows as audio/mp4. */
const m4a = 'audio/x-m4a';

/** Browsers leave the type of many files empty. */
export function mediaTypeOf(name: string, declared: string): string {
  const extension = name.split('.').at(-1)!.toLowerCase();
  const known = byExtension[extension];
  if (known) return known;
  const type = declared.split(';')[0]!.trim().toLowerCase();
  if (type === m4a) return 'audio/mp4';
  return wellFormedMediaType(type) ? type : 'application/octet-stream';
}
/**
 * The types a file picker offers, empty for every file. Some offer M4A only under the
 * browser's own name for it.
 */
export function pickerTypes({ mediaTypes }: AttachmentPolicy): string {
  if (!mediaTypes) return '';
  return (mediaTypes.includes('audio/mp4') ? [...mediaTypes, m4a] : mediaTypes).join(',');
}
/** Whether the text model gets only the name and type of such a file. */
export function unreadByModel(mediaType: string, native: readonly string[] | undefined): boolean {
  return !!native && !textMediaType(mediaType) && !native.includes(mediaType);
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
  if (!allowsMediaType(policy, mediaTypeOf(file.name, file.type)))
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

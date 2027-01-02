import {
  accessSync,
  constants,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  lstatSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  allowsMediaType,
  attachmentKind,
  InputError,
  InvalidInput,
  parseId,
} from '@ovh/core/contracts';
import type {
  AttachmentId,
  AttachmentAvailability,
  AttachmentPolicy,
  AttachmentUpload,
  ConversationAttachment,
  ForwardedAttachment,
  JsonValue,
  SessionId,
  TranscriptAttachment,
  ConversationAttachments,
  UploadedFile,
} from '@ovh/core/contracts';
import { extractDocumentText, readableDocument } from './document-text';
import { decodeImage, imageType, invalidImage, oversizedImage } from './result-images';
import { identity } from './runtime';

const cacheBytes = 8 * 1024 * 1024;
const cacheFiles = 128;
type Cached = { attachment: ConversationAttachment; data?: string };

function failure(error: unknown): 'missing' | 'forbidden' | undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
  if (code === 'EACCES' || code === 'EPERM') return 'forbidden';
}

function readableFile(path: string): AttachmentAvailability {
  try {
    if (!statSync(path).isFile()) return 'unavailable';
    accessSync(path, constants.R_OK);
    return 'available';
  } catch (error) {
    return failure(error) ?? 'unavailable';
  }
}

/** The longest display name a receiver is asked to accept. */
const nameLimit = 200;
export const deletedFileError = 'This file was deleted';
/** The most references one call carries. */
export const forwardedAttachmentLimit = 10;

function localReference(conversation: string): RegExp {
  return new RegExp(`^/v1/conversations/${conversation}/attachments/(upl_[0-9A-HJKMNP-TV-Z]{26})$`);
}

/** Only generated IDs enter paths. User filenames are display metadata. */
export class AttachmentFiles implements ConversationAttachments {
  private readonly cache = new Map<string, Cached>();
  private cachedBytes = 0;
  private readonly extracting = new Map<string, Promise<void>>();
  constructor(
    private readonly root: string,
    readonly policy: AttachmentPolicy,
  ) {}
  private folder(id: SessionId): string {
    return join(this.root, parseId('ses', id));
  }
  private path(session: SessionId, id: AttachmentId): string {
    return join(this.folder(session), parseId('upl', id));
  }
  holds(session: SessionId): boolean {
    const folder = this.folder(session);
    return existsSync(folder) && readdirSync(folder).length > 0;
  }
  upload(session: SessionId, input: AttachmentUpload): ConversationAttachment {
    if (!allowsMediaType(this.policy, input.mediaType))
      throw new InvalidInput('Attachment media type is not allowed');
    if (input.data.length > Math.ceil(this.policy.maxBytes! / 3) * 4)
      throw new InvalidInput('Attachment exceeds profile byte limit');
    const bytes = Buffer.from(input.data, 'base64');
    if (!bytes.length || bytes.toString('base64') !== input.data)
      throw new InvalidInput('Invalid attachment base64');
    if (bytes.length > this.policy.maxBytes!)
      throw new InvalidInput('Attachment exceeds profile byte limit');
    return this.keep(session, parseId('upl', identity.next('upl')), input, bytes);
  }
  /**
   * Stores checked bytes under an ID. A repeat keeps the first file. A failed write leaves
   * nothing behind, so the same ID can be tried again.
   */
  keep(
    session: SessionId,
    id: AttachmentId,
    input: { name: string; mediaType: string; sender?: string },
    bytes: Uint8Array,
  ): ConversationAttachment {
    if (this.deleted(session, id)) throw new InputError(deletedFileError);
    if (this.availability(session, id) === 'available') return this.metadata(session, id);
    const conversationId = parseId('conv', session.replace(/^ses_/, 'conv_'));
    const value: ConversationAttachment = {
      id,
      conversationId,
      name: input.name,
      mediaType: input.mediaType,
      size: bytes.length,
      kind: attachmentKind(input.mediaType),
      reference: `/v1/conversations/${conversationId}/attachments/${id}`,
      ...(input.sender ? { sender: input.sender } : {}),
    };
    this.write(session, value, bytes);
    return value;
  }
  /**
   * Reads the text of a PDF or HTML file once and keeps it beside the file. An empty text
   * file records that there is none, so a repeated upload does not try again.
   */
  extract(session: SessionId, id: AttachmentId): Promise<void> {
    const path = this.path(session, id);
    let running = this.extracting.get(path);
    if (running) return running;
    const { mediaType } = this.metadata(session, id);
    if (!readableDocument(mediaType) || existsSync(`${path}.txt`)) return Promise.resolve();
    running = this.keepText(path, mediaType).finally(() => this.extracting.delete(path));
    this.extracting.set(path, running);
    return running;
  }
  private async keepText(path: string, mediaType: string): Promise<void> {
    try {
      const text = await extractDocumentText({ bytes: readFileSync(path), mediaType });
      // Deleted while it was read: nothing of it comes back.
      if (existsSync(`${path}.deleted`)) return;
      writeFileSync(`${path}.txt.tmp`, text ?? '', { mode: 0o600 });
      renameSync(`${path}.txt.tmp`, `${path}.txt`);
    } catch {
      // The upload stands without text, also when the conversation was deleted meanwhile.
    }
  }
  /** The text read from a PDF or HTML file. Nothing when there is none. */
  text(session: SessionId, id: AttachmentId): string | undefined {
    try {
      return readFileSync(`${this.path(session, id)}.txt`, 'utf8') || undefined;
    } catch {
      return undefined;
    }
  }
  /**
   * Removes one file with its extracted text for good. A mark stays, so that a late or
   * repeated upload cannot bring the same ID back.
   */
  discard(session: SessionId, id: AttachmentId): void {
    const path = this.path(session, id);
    mkdirSync(this.folder(session), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.deleted`, '', { mode: 0o600 });
    this.forget(path);
    for (const suffix of ['.json', '', '.txt', '.txt.tmp'])
      rmSync(`${path}${suffix}`, { force: true });
  }
  deleted(session: SessionId, id: AttachmentId): boolean {
    return existsSync(`${this.path(session, id)}.deleted`);
  }
  /** The metadata appears last and whole, so a file that has it is complete. */
  private write(session: SessionId, value: ConversationAttachment, bytes: Uint8Array): void {
    const path = this.path(session, value.id);
    mkdirSync(this.folder(session), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, bytes, { mode: 0o600 });
      writeFileSync(`${path}.json.tmp`, JSON.stringify(value), { mode: 0o600 });
      renameSync(`${path}.json.tmp`, `${path}.json`);
    } catch (error) {
      rmSync(path, { force: true });
      rmSync(`${path}.json.tmp`, { force: true });
      throw error;
    }
  }
  /**
   * Stores an image from a tool or agent result like an upload. Anything that cannot be
   * shown becomes an entry that says why, without a file behind it.
   */
  keepImage(session: SessionId, data: string): TranscriptAttachment {
    const unshown = (problem: string): TranscriptAttachment => ({
      kind: 'file',
      reference: `ovh:unshown/${identity.next('upl')}`,
      name: problem,
      problem,
    });
    const max = this.policy.maxBytes!;
    // Line breaks add a few percent; the exact limit applies to the decoded bytes.
    if (data.length > max * 2) return unshown(oversizedImage(max));
    const bytes = decodeImage(data);
    const mediaType = bytes && imageType(bytes);
    if (!bytes || !mediaType) return unshown(invalidImage);
    if (bytes.length > max) return unshown(oversizedImage(max));
    if (!allowsMediaType(this.policy, mediaType))
      return unshown(`Image not shown: this profile does not accept ${mediaType} files.`);
    try {
      const name = `image.${mediaType.slice('image/'.length)}`;
      const stored = this.upload(session, { name, mediaType, data: bytes.toString('base64') });
      const { kind, reference } = stored;
      return { kind, reference, name, mediaType };
    } catch {
      return unshown('Image not shown: it could not be saved.');
    }
  }
  /** A cache never answers for a deleted file: another instance may have deleted it. */
  private cached(session: SessionId, id: AttachmentId): Cached | undefined {
    const key = this.path(session, id);
    if (this.deleted(session, id)) this.forget(key);
    return this.cache.get(key);
  }
  metadata(session: SessionId, id: AttachmentId): ConversationAttachment {
    const key = this.path(session, id);
    const prior = this.cached(session, id);
    if (prior) {
      this.remember(key, prior);
      return prior.attachment;
    }
    const path = `${key}.json`;
    if (!existsSync(path)) throw new InputError('Attachment not found');
    const attachment = JSON.parse(readFileSync(path, 'utf8')) as ConversationAttachment;
    this.remember(key, { attachment });
    return attachment;
  }
  download(session: SessionId, id: AttachmentId): ReturnType<ConversationAttachments['download']> {
    const path = this.path(session, id);
    try {
      // Read both files afresh, even when the model path has cached this upload.
      const attachment = JSON.parse(readFileSync(`${path}.json`, 'utf8')) as ConversationAttachment;
      return { attachment, bytes: readFileSync(path) };
    } catch (error) {
      const status = failure(error);
      if (status) return { status };
      throw error;
    }
  }
  /** What an ID names in this conversation. Nothing for an unknown or unfinished one. */
  kind(session: SessionId, id: string): 'image' | 'file' | undefined {
    try {
      return this.metadata(session, parseId('upl', id)).kind;
    } catch {
      return undefined;
    }
  }
  /** The transcript references of the files that call arguments name by their ID. */
  named(session: SessionId, input: JsonValue): TranscriptAttachment[] {
    const conversation = session.replace(/^ses_/, 'conv_');
    const ids = JSON.stringify(input).match(/upl_[0-9A-HJKMNP-TV-Z]{26}/g) ?? [];
    return [...new Set(ids)].map((id) => ({
      kind: this.kind(session, id) ?? 'file',
      reference: `/v1/conversations/${conversation}/attachments/${id}`,
    }));
  }
  /** A complete file as a message names it. Nothing for an unknown or unfinished one. */
  uploaded(session: SessionId, id: AttachmentId): UploadedFile | undefined {
    if (this.availability(session, id) !== 'available') return;
    const { name, mediaType, size } = this.metadata(session, id);
    return { file_id: id, name, media_type: mediaType, size };
  }
  availability(session: SessionId, id: AttachmentId): AttachmentAvailability {
    const path = this.path(session, id);
    const metadata = readableFile(`${path}.json`);
    return metadata === 'available' ? readableFile(path) : metadata;
  }
  source(session: SessionId, id: AttachmentId) {
    const attachment = this.metadata(session, id);
    const location = this.path(session, id);
    const prior = this.cached(session, id)?.data;
    const data = prior ?? readFileSync(location).toString('base64');
    if (prior === undefined && data.length <= cacheBytes)
      this.remember(location, { attachment, data });
    return { attachment, data, location };
  }
  private forget(key: string): void {
    this.cachedBytes -= this.cache.get(key)?.data?.length ?? 0;
    this.cache.delete(key);
  }
  private remember(key: string, value: Cached): void {
    this.forget(key);
    this.cache.set(key, value);
    this.cachedBytes += value.data?.length ?? 0;
    while (this.cache.size > cacheFiles || this.cachedBytes > cacheBytes)
      this.forget(this.cache.keys().next().value!);
  }
  /**
   * Turn transcript references into path references for another program. An entry needs an
   * upload ID of this conversation and a readable regular file. Anything else is left out.
   */
  forward(session: SessionId, references: readonly TranscriptAttachment[]): ForwardedAttachment[] {
    const conversation = session.replace(/^ses_/, 'conv_');
    const forwarded: ForwardedAttachment[] = [];
    for (const { reference } of references) {
      const id = reference.match(localReference(conversation))?.[1] as AttachmentId | undefined;
      const entry = id && this.forwardable(session, id);
      if (entry) forwarded.push(entry);
    }
    return forwarded;
  }
  /** A broken or replaced file costs its own entry, never the call. */
  private forwardable(session: SessionId, id: AttachmentId): ForwardedAttachment | undefined {
    try {
      const path = resolve(this.path(session, id));
      if (this.availability(session, id) !== 'available' || !lstatSync(path).isFile()) return;
      const { name, mediaType, size } = this.metadata(session, id);
      return { id, name: [...name].slice(0, nameLimit).join(''), mediaType, size, path };
    } catch {
      return undefined;
    }
  }
  remove(session: SessionId): void {
    const prefix = `${this.folder(session)}/`;
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.forget(key);
    rmSync(this.folder(session), { recursive: true, force: true });
  }
}

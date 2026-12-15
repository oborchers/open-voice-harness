import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { InputError, parseId } from '@ovh/core/contracts';
import type {
  AttachmentId,
  AttachmentPolicy,
  AttachmentUpload,
  ConversationAttachment,
  SessionId,
  ConversationAttachments,
} from '@ovh/core/contracts';
import { identity } from './runtime';

const cacheBytes = 8 * 1024 * 1024;
const cacheFiles = 128;
type Cached = { attachment: ConversationAttachment; data?: string };

/** Only generated IDs enter paths. User filenames are display metadata. */
export class AttachmentFiles implements ConversationAttachments {
  private readonly cache = new Map<string, Cached>();
  private cachedBytes = 0;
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
  upload(session: SessionId, input: AttachmentUpload): ConversationAttachment {
    if (!this.policy.mediaTypes!.includes(input.mediaType))
      throw new InputError('Attachment media type is not allowed');
    if (input.data.length > Math.ceil(this.policy.maxBytes! / 3) * 4)
      throw new InputError('Attachment exceeds profile byte limit');
    const bytes = Buffer.from(input.data, 'base64');
    if (!bytes.length || bytes.toString('base64') !== input.data)
      throw new InputError('Invalid attachment base64');
    if (bytes.length > this.policy.maxBytes!)
      throw new InputError('Attachment exceeds profile byte limit');
    const id = parseId('upl', identity.next('upl'));
    const conversationId = parseId('conv', session.replace(/^ses_/, 'conv_'));
    const value: ConversationAttachment = {
      id,
      conversationId,
      name: input.name,
      mediaType: input.mediaType,
      size: bytes.length,
      kind: input.mediaType.startsWith('image/') ? 'image' : 'file',
      reference: `/v1/conversations/${conversationId}/attachments/${id}`,
    };
    mkdirSync(this.folder(session), { recursive: true, mode: 0o700 });
    writeFileSync(this.path(session, id), bytes, { mode: 0o600, flag: 'wx' });
    writeFileSync(`${this.path(session, id)}.json`, JSON.stringify(value), {
      mode: 0o600,
      flag: 'wx',
    });
    return value;
  }
  metadata(session: SessionId, id: AttachmentId): ConversationAttachment {
    const key = this.path(session, id);
    const prior = this.cache.get(key);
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
  read(session: SessionId, id: AttachmentId): Uint8Array {
    this.metadata(session, id);
    return readFileSync(this.path(session, id));
  }
  exists(session: SessionId, id: AttachmentId): boolean {
    const path = this.path(session, id);
    return (
      statSync(path, { throwIfNoEntry: false })?.isFile() === true &&
      statSync(`${path}.json`, { throwIfNoEntry: false })?.isFile() === true
    );
  }
  source(session: SessionId, id: AttachmentId) {
    const attachment = this.metadata(session, id);
    const location = this.path(session, id);
    const prior = this.cache.get(location)?.data;
    const data = prior ?? Buffer.from(this.read(session, id)).toString('base64');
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
  remove(session: SessionId): void {
    const prefix = `${this.folder(session)}/`;
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.forget(key);
    rmSync(this.folder(session), { recursive: true, force: true });
  }
}

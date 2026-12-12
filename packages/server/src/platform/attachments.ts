import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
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

/** Only generated IDs enter paths. User filenames are display metadata. */
export class AttachmentFiles implements ConversationAttachments {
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
    const path = `${this.path(session, id)}.json`;
    if (!existsSync(path)) throw new InputError('Attachment not found');
    return JSON.parse(readFileSync(path, 'utf8')) as ConversationAttachment;
  }
  read(session: SessionId, id: AttachmentId): Uint8Array {
    this.metadata(session, id);
    return readFileSync(this.path(session, id));
  }
  source(session: SessionId, id: AttachmentId) {
    return {
      attachment: this.metadata(session, id),
      data: Buffer.from(this.read(session, id)).toString('base64'),
      location: this.path(session, id),
    };
  }
  remove(session: SessionId): void {
    rmSync(this.folder(session), { recursive: true, force: true });
  }
}

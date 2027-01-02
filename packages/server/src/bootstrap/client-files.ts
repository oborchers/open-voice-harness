import type { Store } from '@ovh/core';
import { allowsMediaType, InputError, parseId } from '@ovh/core/contracts';
import type {
  AttachmentId,
  EffectiveConfig,
  FileLookup,
  FileUpload,
  SessionId,
  UploadedFile,
} from '@ovh/core/contracts';
import { bytesHash, identity, newToken } from '../platform/runtime';
import { imageType } from '../platform/result-images';
import { deletedFileError, type AttachmentFiles } from '../platform/attachments';
import type { BasisFiles } from '../platform/basis-files';
import type { ArtifactSender } from '../ingress/artifact-client';
import { transferPath, type ClientFiles } from '../ingress/file-client';

const lifetime = 10 * 60 * 1000;
/** The image types whose bytes are recognised, so a wrong label is refused. */
const recognised = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

interface Ticket {
  /** None for a basis file, which belongs to the working folder. */
  session?: SessionId;
  file: AttachmentId;
  expires: number;
  /** Declared by the sender of an upload. A download address has none. */
  upload?: FileUpload & { sender: string; principal: string };
}

/** Addresses live in memory only. A restart drops them and the sender asks again. */
function addresses(publicUrl: string | undefined) {
  const tickets = new Map<string, Ticket>();
  const external = publicUrl ? new URL(publicUrl) : undefined;
  return {
    issue(ticket: Omit<Ticket, 'expires'>, host: string) {
      const now = Date.now();
      for (const [secret, { expires }] of tickets) if (expires <= now) tickets.delete(secret);
      const secret = newToken();
      const expires = now + lifetime;
      tickets.set(secret, { ...ticket, expires });
      // Behind the public address the proxy ends TLS. Every other caller came in directly.
      const origin = external?.host === host.toLowerCase() ? external.origin : `http://${host}`;
      const url = `${origin}${transferPath}${secret}`;
      return { url, expires_at: new Date(expires).toISOString() };
    },
    find(secret: string): Ticket | undefined {
      const ticket = tickets.get(secret);
      return ticket && ticket.expires > Date.now() ? ticket : undefined;
    },
  };
}

function verify(bytes: Uint8Array, declared: FileUpload): void {
  if (bytes.length !== declared.size)
    throw new InputError(
      `File size differs: declared ${declared.size} bytes, received ${bytes.length}`,
    );
  if (bytesHash(bytes) !== declared.sha256)
    throw new InputError('File SHA-256 differs from the declared value');
  const { media_type: type } = declared;
  const actual = type.startsWith('image/') ? imageType(Buffer.from(bytes)) : undefined;
  if (type.startsWith('image/') && (actual || recognised.includes(type)) && actual !== type)
    throw new InputError(`File content is not ${type}`);
}

export function clientFiles(
  store: Store,
  { cwd: folder, config }: { cwd: string; config: EffectiveConfig },
  attachments: AttachmentFiles,
  basis: BasisFiles,
): ClientFiles {
  const publicUrl = config.values.server.public_url;
  const open = addresses(publicUrl);
  const session = (conversation: NonNullable<FileUpload['conversation_id']>) =>
    store.conversations.get(folder, conversation).sessionId;

  /** The conversation that gets the file, or none for a basis file. */
  function destination({ basis: onlyBasis, conversation_id }: FileUpload) {
    if (onlyBasis) {
      if (conversation_id) throw new InputError('Send basis or conversation_id, not both');
      return;
    }
    if (!conversation_id)
      throw new InputError('Invalid file upload: missing required field "conversation_id"');
    return session(conversation_id);
  }

  async function stored(owner: SessionId | undefined, file: AttachmentId): Promise<boolean> {
    if (!owner) return !!basis.get(file);
    // A retry of an upload whose file was deleted since must not restore it.
    if (attachments.deleted(owner, file))
      throw new InputError(`${deletedFileError}. Upload it again with a new idempotency_key.`);
    if (attachments.availability(owner, file) !== 'available') return false;
    // The reading may still run, or a restart interrupted it. A stored file has its text.
    await attachments.extract(owner, file);
    return true;
  }

  async function upload(credential: ArtifactSender, input: FileUpload, host: string) {
    const { maxBytes } = attachments.policy;
    if (!allowsMediaType(attachments.policy, input.media_type))
      throw new InputError(`File media type ${input.media_type} is not allowed`);
    if (input.size > maxBytes!) throw new InputError(`File exceeds the ${maxBytes} byte limit`);
    const sender = input.sender ?? credential.name;
    const owner = destination(input);
    const id = identity.next('upl');
    const { conversation_id, name, media_type, size, sha256 } = input;
    // The key remembers the ID alone, so a retry after a restart names the same file.
    const file = store.mutate(
      `file-upload:${folder}:${JSON.stringify([credential.principal, sender])}`,
      input.idempotency_key ?? id,
      JSON.stringify([
        conversation_id,
        name,
        media_type,
        size,
        sha256,
        ...(owner ? [] : ['basis']),
      ]),
      () => parseId('upl', id),
    );
    if (await stored(owner, file)) return { file_id: file };
    const declared = { ...input, sender, principal: credential.principal };
    const ticket = { ...(owner ? { session: owner } : {}), file, upload: declared };
    const { url, expires_at } = open.issue(ticket, host);
    return { file_id: file, upload_url: url, expires_at };
  }

  /** What a download address names, as the caller may see it. */
  function found({ conversation_id, file_id }: FileLookup, principal: string | undefined) {
    if (conversation_id) {
      const owner = session(conversation_id);
      if (attachments.availability(owner, file_id) !== 'available') return;
      const { name, mediaType, size, sender } = attachments.metadata(owner, file_id);
      const file = { file_id, conversation_id, name, media_type: mediaType, size };
      return { session: owner, file: { ...file, ...(sender ? { sender } : {}) } };
    }
    const kept = basis.get(file_id);
    // Only the user and the sender of a basis file read it.
    if (!kept || (principal !== undefined && kept.principal !== principal)) return;
    const { name, mediaType, size, sender } = kept;
    return { file: { file_id, name, media_type: mediaType, size, sender } };
  }

  function download(input: FileLookup, host: string, principal: string | undefined) {
    const match = found(input, principal);
    if (!match) return;
    const { session: owner, file } = match;
    const ticket = { ...(owner ? { session: owner } : {}), file: file.file_id };
    const { url, expires_at } = open.issue(ticket, host);
    return { ...file, download_url: url, expires_at };
  }

  function receiver(secret: string) {
    const ticket = open.find(secret);
    if (!ticket?.upload) return;
    const { file, upload: declared } = ticket;
    const { name, media_type: mediaType, sender, principal, conversation_id } = declared;
    const keep = async (bytes: Uint8Array): Promise<UploadedFile> => {
      verify(bytes, declared);
      const stored = { file_id: file, name, media_type: mediaType, size: bytes.length };
      if (!conversation_id) {
        basis.keep({ id: file, name, mediaType, size: bytes.length, principal, sender }, bytes);
        return stored;
      }
      // The conversation may be gone since the address was given out.
      const owner = session(conversation_id);
      attachments.keep(owner, file, { name, mediaType, sender }, bytes);
      await attachments.extract(owner, file);
      return stored;
    };
    return { size: declared.size, store: keep };
  }

  /** The bytes of a basis file. A sender gets its own alone. */
  function read(file: AttachmentId, principal: string | undefined) {
    const kept = basis.read(file);
    if (!kept || (principal !== undefined && kept.file.principal !== principal)) return;
    const { name, mediaType } = kept.file;
    return { attachment: { name, mediaType }, bytes: kept.bytes };
  }

  function content(secret: string) {
    const ticket = open.find(secret);
    if (!ticket || ticket.upload) return;
    if (!ticket.session) return read(ticket.file, undefined);
    const conversation = ticket.session.replace(/^ses_/, 'conv_');
    session(conversation as NonNullable<FileUpload['conversation_id']>);
    const result = attachments.download(ticket.session, ticket.file);
    return 'status' in result ? undefined : result;
  }

  return { upload, download, receiver, read, content };
}

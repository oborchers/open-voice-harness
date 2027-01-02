import type { Store } from '@ovh/core';
import { allowsMediaType, InputError, InvalidInput, parseId } from '@ovh/core/contracts';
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
import type { ArtifactSender } from '../ingress/artifact-client';
import { senderConversation } from './message-routing';
import { transferPath, type ClientFiles } from '../ingress/file-client';

const lifetime = 10 * 60 * 1000;
/** The image types whose bytes are recognised, so a wrong label is refused. */
const recognised = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

interface Ticket {
  session: SessionId;
  file: AttachmentId;
  expires: number;
  /** Declared by the sender of an upload, with its destination. A download address has none. */
  upload?: FileUpload & Pick<FileLookup, 'conversation_id'> & { sender: string };
}

const conversationOf = (session: SessionId) =>
  session.replace(/^ses_/, 'conv_') as FileLookup['conversation_id'];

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
    throw new InvalidInput(
      `File size differs in field size: declared ${declared.size} bytes, received ${bytes.length}`,
    );
  if (bytesHash(bytes) !== declared.sha256)
    throw new InvalidInput('File SHA-256 differs from the declared value in field sha256');
  const { media_type: type } = declared;
  const actual = type.startsWith('image/') ? imageType(Buffer.from(bytes)) : undefined;
  if (type.startsWith('image/') && (actual || recognised.includes(type)) && actual !== type)
    throw new InvalidInput('File content is not the type in field media_type');
}

export function clientFiles(
  store: Store,
  { cwd: folder, config }: { cwd: string; config: EffectiveConfig },
  attachments: AttachmentFiles,
  current: () => SessionId,
): ClientFiles {
  const publicUrl = config.values.server.public_url;
  const open = addresses(publicUrl);
  const session = (conversation: FileLookup['conversation_id']) =>
    store.conversations.get(folder, conversation).sessionId;

  async function upload(credential: ArtifactSender, input: FileUpload, host: string) {
    const { maxBytes } = attachments.policy;
    if (!allowsMediaType(attachments.policy, input.media_type))
      throw new InvalidInput('File media type is not allowed in field media_type');
    if (input.size > maxBytes!)
      throw new InvalidInput(`File exceeds the ${maxBytes} byte limit in field size`);
    const sender = input.sender ?? credential.name;
    if (input.conversation_id) session(input.conversation_id);
    const id = identity.next('upl');
    const { name, media_type, size, sha256 } = input;
    const chosen = () =>
      input.conversation_id ??
      conversationOf(senderConversation({ store, folder, current }, credential, 'conversation_id'));
    // A refused choice keeps no key, so the sender can name the conversation and try again.
    const { file, conversation_id } = store.transaction(() => {
      // The key remembers the ID alone, so a retry after a restart names the same file.
      const file = store.mutate(
        `file-upload:${folder}:${JSON.stringify([credential.principal, sender])}`,
        input.idempotency_key ?? id,
        JSON.stringify([input.conversation_id, name, media_type, size, sha256]),
        () => parseId('upl', id),
      );
      // A retry keeps the destination of the first call, also after another one was selected.
      const destination = `file-destination:${folder}`;
      return { file, conversation_id: store.mutate(destination, file, '', chosen) };
    });
    const owner = session(conversation_id);
    // A retry of an upload whose file was deleted since must not restore it.
    if (attachments.deleted(owner, file))
      throw new InputError(`${deletedFileError}. Upload it again with a new idempotency_key.`);
    if (attachments.availability(owner, file) === 'available') {
      // The reading may still run, or a restart interrupted it. A stored file has its text.
      await attachments.extract(owner, file);
      return { file_id: file, conversation_id };
    }
    const ticket = { session: owner, file, upload: { ...input, conversation_id, sender } };
    const { url, expires_at } = open.issue(ticket, host);
    return { file_id: file, conversation_id, upload_url: url, expires_at };
  }

  function download({ conversation_id, file_id }: FileLookup, host: string) {
    const owner = session(conversation_id);
    if (attachments.availability(owner, file_id) !== 'available') return;
    const { name, mediaType, size, sender } = attachments.metadata(owner, file_id);
    const { url, expires_at } = open.issue({ session: owner, file: file_id }, host);
    const file = { file_id, conversation_id, name, media_type: mediaType, size };
    return { ...file, ...(sender ? { sender } : {}), download_url: url, expires_at };
  }

  function receiver(secret: string) {
    const ticket = open.find(secret);
    if (!ticket?.upload) return;
    const { file, upload: declared } = ticket;
    const store = async (bytes: Uint8Array): Promise<UploadedFile> => {
      verify(bytes, declared);
      // The conversation may be gone since the address was given out.
      const owner = session(declared.conversation_id);
      const { name, media_type: mediaType, sender } = declared;
      const kept = attachments.keep(owner, file, { name, mediaType, sender }, bytes);
      await attachments.extract(owner, file);
      return { file_id: file, name: kept.name, media_type: kept.mediaType, size: kept.size };
    };
    return { size: declared.size, store };
  }

  function content(secret: string) {
    const ticket = open.find(secret);
    if (!ticket || ticket.upload) return;
    session(conversationOf(ticket.session));
    const found = attachments.download(ticket.session, ticket.file);
    return 'status' in found ? undefined : found;
  }

  return { upload, download, receiver, content };
}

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
import type { BasisFiles } from '../platform/basis-files';
import { basisTransfers } from './client-basis-files';
import type { ArtifactSender } from '../ingress/artifact-client';
import { senderConversation } from './message-routing';
import { transferPath, type ClientFiles, type DroppedFile } from '../ingress/file-client';

const lifetime = 10 * 60 * 1000;
/** The image types whose bytes are recognised, so a wrong label is refused. */
const recognised = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

type Conversation = FileLookup['conversation_id'] & string;

interface Ticket {
  /** None for a basis file, which belongs to the working folder. */
  session?: SessionId;
  file: AttachmentId;
  expires: number;
  /** Declared by the sender of an upload, with its destination. A download address has none. */
  upload?: FileUpload & { sender: string; principal: string };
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

interface Files {
  store: Store;
  folder: string;
  attachments: AttachmentFiles;
  basis: ReturnType<typeof basisTransfers>;
  open: ReturnType<typeof addresses>;
  current: () => SessionId;
}

const sessionOf = ({ store, folder }: Files, conversation: Conversation) =>
  store.conversations.get(folder, conversation).sessionId;

/** The ID of the declared file and the conversation that gets it. A basis file has none. */
function identify(
  files: Files,
  credential: ArtifactSender,
  input: FileUpload & { sender: string },
): { file: AttachmentId; conversation_id?: Conversation } {
  const { store, folder, current } = files;
  const id = identity.next('upl');
  const { name, media_type, size, sha256, sender } = input;
  const declared = [input.conversation_id, name, media_type, size, sha256];
  const chosen = () =>
    input.conversation_id ??
    conversationOf(senderConversation({ store, folder, current }, credential, 'conversation_id'));
  // A refused choice keeps no key, so the sender can name the conversation and try again.
  return store.transaction(() => {
    // The key remembers the ID alone, so a retry after a restart names the same file.
    const file = store.mutate(
      `file-upload:${folder}:${JSON.stringify([credential.principal, sender])}`,
      input.idempotency_key ?? id,
      JSON.stringify(input.basis ? [...declared, 'basis'] : declared),
      () => parseId('upl', id),
    );
    if (input.basis) return { file };
    // A retry keeps the destination of the first call, also after another one was selected.
    const destination = `file-destination:${folder}`;
    return { file, conversation_id: store.mutate(destination, file, '', chosen) as Conversation };
  });
}

/** Whether the bytes of this ID are there already. */
async function stored(
  { attachments, basis }: Files,
  owner: SessionId | undefined,
  file: AttachmentId,
): Promise<boolean> {
  if (!owner) return basis.has(file);
  // A retry of an upload whose file was deleted since must not restore it.
  if (attachments.deleted(owner, file))
    throw new InputError(`${deletedFileError}. Upload it again with a new idempotency_key.`);
  if (attachments.availability(owner, file) !== 'available') return false;
  // The reading may still run, or a restart interrupted it. A stored file has its text.
  await attachments.extract(owner, file);
  return true;
}

function checkUpload({ attachments }: Files, input: FileUpload): void {
  const { maxBytes } = attachments.policy;
  if (!allowsMediaType(attachments.policy, input.media_type))
    throw new InvalidInput('File media type is not allowed in field media_type');
  if (input.size > maxBytes!)
    throw new InvalidInput(`File exceeds the ${maxBytes} byte limit in field size`);
  if (input.basis && input.conversation_id)
    throw new InvalidInput('Send basis or conversation_id, not both: remove field conversation_id');
}

async function upload(files: Files, credential: ArtifactSender, input: FileUpload, host: string) {
  checkUpload(files, input);
  const sender = input.sender ?? credential.name;
  if (input.conversation_id) sessionOf(files, input.conversation_id);
  const { file, conversation_id } = identify(files, credential, { ...input, sender });
  const owner = conversation_id && sessionOf(files, conversation_id);
  const named = { file_id: file, ...(conversation_id ? { conversation_id } : {}) };
  if (await stored(files, owner, file)) return named;
  const declared = { ...input, ...named, sender, principal: credential.principal };
  const ticket = { ...(owner ? { session: owner } : {}), file, upload: declared };
  const { url, expires_at } = files.open.issue(ticket, host);
  return { ...named, upload_url: url, expires_at };
}

/** A file that the user dropped on the canvas: it belongs to the folder and no conversation. */
function drop(files: Files, file: DroppedFile, bytes: Uint8Array): AttachmentId {
  const { name, mediaType, topic, area } = file;
  if (!bytes.length) throw new InvalidInput('The file is empty');
  checkUpload(files, { name, media_type: mediaType, size: bytes.length, sha256: '', basis: true });
  const id = parseId('upl', identity.next('upl'));
  const placed = { ...(topic && { topic }), ...(area && { area }) };
  files.basis.keep(
    { id, name, mediaType, principal: 'user', sender: 'user', ...placed },
    bytes,
  );
  return id;
}

/** What a download address names, as the caller may see it. */
function found(files: Files, lookup: FileLookup, principal: string | undefined) {
  const { conversation_id, file_id } = lookup;
  if (!conversation_id) {
    const file = files.basis.describe(file_id, principal);
    return file && { file };
  }
  const owner = sessionOf(files, conversation_id);
  if (files.attachments.availability(owner, file_id) !== 'available') return;
  const { name, mediaType, size, sender } = files.attachments.metadata(owner, file_id);
  const file = { file_id, conversation_id, name, media_type: mediaType, size };
  return { session: owner, file: { ...file, ...(sender ? { sender } : {}) } };
}

function receiver(files: Files, secret: string) {
  const ticket = files.open.find(secret);
  if (!ticket?.upload) return;
  const { file, upload: declared } = ticket;
  const { name, media_type: mediaType, sender, principal, conversation_id } = declared;
  const keep = async (bytes: Uint8Array): Promise<UploadedFile> => {
    verify(bytes, declared);
    const result = { file_id: file, name, media_type: mediaType, size: bytes.length };
    if (!conversation_id) {
      files.basis.keep({ id: file, name, mediaType, principal, sender }, bytes);
      return result;
    }
    // The conversation may be gone since the address was given out.
    const owner = sessionOf(files, conversation_id);
    files.attachments.keep(owner, file, { name, mediaType, sender }, bytes);
    await files.attachments.extract(owner, file);
    return result;
  };
  return { size: declared.size, store: keep };
}

function content(files: Files, secret: string) {
  const ticket = files.open.find(secret);
  if (!ticket || ticket.upload) return;
  if (!ticket.session) return files.basis.read(ticket.file, undefined);
  sessionOf(files, conversationOf(ticket.session) as Conversation);
  const result = files.attachments.download(ticket.session, ticket.file);
  return 'status' in result ? undefined : result;
}

export function clientFiles(
  store: Store,
  { cwd: folder, config }: { cwd: string; config: EffectiveConfig },
  attachments: AttachmentFiles,
  basis: BasisFiles,
  current: () => SessionId,
): ClientFiles {
  const open = addresses(config.values.server.public_url);
  const transfers = basisTransfers(basis, (principal, file) =>
    store.workspace.decisions.orders.grants(folder, principal, file),
  );
  const files = { store, folder, attachments, basis: transfers, open, current };
  function download(input: FileLookup, host: string, principal: string | undefined) {
    const match = found(files, input, principal);
    if (!match) return;
    const { session, file } = match;
    const ticket = { ...(session ? { session } : {}), file: file.file_id };
    const { url, expires_at } = open.issue(ticket, host);
    return { ...file, download_url: url, expires_at };
  }
  return {
    maxDropBytes: attachments.policy.maxBytes!,
    drop: (file, bytes) => drop(files, file, bytes),
    upload: (credential, input, host) => upload(files, credential, input, host),
    download,
    receiver: (secret) => receiver(files, secret),
    read: (file, principal) => transfers.read(file, principal),
    content: (secret) => content(files, secret),
  };
}

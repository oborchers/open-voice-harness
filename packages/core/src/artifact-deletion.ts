import type {
  Artifact,
  ArtifactData,
  Call,
  DatabasePort,
  JsonValue,
  Message,
  Record as StateRecord,
  SessionId,
  TranscriptEntry,
  TranscriptInput,
  TranscriptToolEvent,
} from './contracts';
import type { Conversations } from './conversation';
import type { Kernel } from './kernel';
import { removeFileTraces, type FilePorts, type FileTraces } from './file-deletion';
import { withTaskTopic } from './topics';
import { jsonObject } from './json';

const deletedNote = 'A text of this conversation was deleted.';
const hidden: TranscriptToolEvent = { kind: 'tool_result', tool: 'artifact', state: 'completed' };
/** What the one remaining entry of a deleted text says, to the user and to a model. */
const line: TranscriptInput = {
  role: 'agent',
  origin: 'agent',
  hearing: 'received',
  text: deletedNote,
  toolEvent: { ...hidden, artifactDeleted: true },
};

interface Ports {
  db: DatabasePort;
  kernel: Pick<Kernel, 'append' | 'session' | 'record' | 'matchRecords'>;
  conversations: Pick<Conversations, 'history' | 'rewrite' | 'discardRecording'> &
    FilePorts['conversations'];
  acpOutput: FilePorts['acpOutput'];
  calls(session: SessionId): Call[];
  putRecord(record: StateRecord): void;
  addEntry(session: SessionId, entry: TranscriptInput): void;
}

/** The text that a finished call of the model's own tool reported, such as the one it created. */
function reported(call: Record<string, JsonValue>): JsonValue | undefined {
  const { text } = jsonObject(call['result']);
  if (typeof text !== 'string' || !text.startsWith('{')) return;
  return jsonObject(jsonObject(JSON.parse(text))['result'])['artifactId'];
}

/** Calls of the artifact tool on this text. A delete itself holds no wording and still runs. */
function callsAbout(ports: Ports, artifact: Artifact): Call[] {
  return ports.calls(artifact.sessionId).filter(({ data }) => {
    const call = jsonObject(data);
    const input = jsonObject(call['input']);
    if (call['name'] !== 'artifact' || input['action'] === 'delete') return false;
    return input['id'] === artifact.id || reported(call) === artifact.id;
  });
}

/** The call stays, so a repeated provider call runs nothing. Its wording goes. */
function blankedCall(call: Call, id: string): Call {
  const data = { ...jsonObject(call.data) };
  data['input'] = { action: jsonObject(data['input'])['action']!, id };
  if (data['result']) {
    const text = JSON.stringify({ result: { artifactId: id, state: 'deleted' } });
    data['result'] = { ...jsonObject(data['result']), text };
  }
  delete data['displayName'];
  delete data['attachments'];
  return { ...call, data };
}

function blankedMessage(message: Message): Message {
  const data = { ...jsonObject(message.data), text: deletedNote };
  return { ...message, state: message.state === 'queued' ? 'withdrawn' : message.state, data };
}

/** The line that stays for a deleted text, or for a deleted file. */
function lineFor({ data }: Artifact): TranscriptInput {
  if (!data.file) return line;
  const toolEvent: TranscriptToolEvent = { ...line.toolEvent!, fileDeleted: true };
  return { ...line, text: 'A file of this conversation was deleted.', toolEvent };
}

/** The one line that stays, or a hidden row. Neither keeps wording, sender or a way to open it. */
function blankedEntry(entry: TranscriptEntry, kept: TranscriptInput | undefined): TranscriptEntry {
  const { sequence, conversationId, time } = entry;
  const row = { ...(kept ?? line), sequence, conversationId, time };
  return kept ? row : { ...row, text: '', toolEvent: hidden, toolDelivery: true };
}

/** Leaves one quiet line at the place of the first card of the text and hides its other entries. */
function rewriteEntries(ports: Ports, artifact: Artifact, calls: Call[]): TranscriptEntry[] {
  const { sessionId, id } = artifact;
  const ids = new Set<string>(calls.map((call) => call.id));
  const about = ports.conversations
    .history(sessionId)
    .filter(({ toolEvent }) => toolEvent?.artifactId === id || ids.has(toolEvent?.callId ?? ''));
  const card = about.find(({ toolEvent }) => toolEvent?.artifactId === id) ?? about[0];
  return about.map((entry) => {
    const next = blankedEntry(entry, entry === card ? lineFor(artifact) : undefined);
    const model = next.toolDelivery ? '' : next.text;
    ports.conversations.rewrite(sessionId, next, { role: 'agent', text: model });
    return next;
  });
}

/** Events that carried the wording. Clients learn the deletion from the events that follow. */
function removeEvents(
  db: DatabasePort,
  artifact: Artifact,
  records: string[],
  sequences: number[],
): void {
  db.query(
    `DELETE FROM events WHERE session_id=?1 AND (
      (json_extract(value,'$.type') IN ('record.changed','tool.requested','tool.running')
        AND json_extract(value,'$.data.id') IN (SELECT value FROM json_each(?2)))
      OR (json_extract(value,'$.type')='tool.requested'
        AND json_extract(value,'$.data.name')='artifact'
        AND json_extract(value,'$.data.input.id')=?4)
      OR (json_extract(value,'$.type')='conversation.transcript'
        AND json_extract(value,'$.data.sequence') IN (SELECT value FROM json_each(?3)))
      OR (json_extract(value,'$.type')='external.input'
        AND (instr(value,?4)>0 OR instr(value,?5)>0)))`,
  ).run(
    artifact.sessionId,
    JSON.stringify(records),
    JSON.stringify(sequences),
    artifact.id,
    artifact.data.file?.id ?? artifact.id,
  );
}

/** A file also leaves the messages it came with. A text has no such traces. */
function fileTraces(ports: Ports, artifact: Artifact, cards: TranscriptEntry[]): FileTraces {
  const { sessionId, data } = artifact;
  if (!data.file) return { entries: [], notices: [], result: false };
  const done = new Set(cards.map(({ sequence }) => sequence));
  return removeFileTraces(ports, sessionId, data.file.id, done);
}

/**
 * Removes one text or file for good, within the caller's transaction. The conversation itself,
 * copies that were sent elsewhere and the images a text shows stay.
 */
export function removeArtifact(
  ports: Ports,
  artifact: Artifact,
  by: ArtifactData['changedBy']['kind'],
): void {
  const { db, kernel } = ports;
  const { sessionId, id } = artifact;
  const session = kernel.session(sessionId);
  const calls = callsAbout(ports, artifact);
  const notices = kernel
    .matchRecords<Message>(sessionId, "kind='msg'")
    .filter(({ data }) => jsonObject(data)['originId'] === id);
  const cards = rewriteEntries(ports, artifact, calls);
  const traces = fileTraces(ports, artifact, cards);
  const entries = [...cards, ...traces.entries];
  const records = [
    id,
    ...calls.flatMap(({ id: call, data }) => [call, jsonObject(data)['providerCallId']]),
    ...[...notices, ...traces.notices].map((notice) => notice.id),
  ] as string[];
  removeEvents(
    db,
    artifact,
    records,
    entries.map(({ sequence }) => sequence),
  );
  // Only the key stays: a retry of the create cannot bring the text back.
  db.query(
    `UPDATE idempotency SET fingerprint='', result=''
      WHERE (scope GLOB 'artifact-create:*' OR scope GLOB 'artifact-change:*'
        OR substr(scope,1,10)='["canvas",') AND instr(result,?)>0`,
  ).run(id);
  db.query('DELETE FROM records WHERE id=?').run(id);
  ports.conversations.discardRecording(sessionId);
  for (const call of calls) ports.putRecord(blankedCall(call, id));
  for (const notice of notices) ports.putRecord(blankedMessage(notice));
  for (const notice of traces.notices) ports.putRecord(notice);
  for (const entry of entries.map((next) => withTaskTopic(kernel, next)))
    kernel.append(session, 'conversation.transcript', 'runtime', [sessionId], entry);
  if (!entries.length && !traces.result) ports.addEntry(sessionId, lineFor(artifact));
  kernel.append(session, 'artifact.deleted', 'runtime', [id], { id, by });
  if (artifact.data.received) kernel.append(session, 'inbox.changed', 'runtime', [], {});
}

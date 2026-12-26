import type { AcpOutputEntry, DatabasePort } from '../contracts';
import { jsonObject } from '../json';

type Contents = { text: string } | { base64: string };
export type ReturnedFile = { name: string; mediaType: string } & Contents;

/** Embedded content in the agent's answer, with no lookup of its resource URI. */
export function acpReturnedFile({ phase, update }: AcpOutputEntry): ReturnedFile | undefined {
  const message = jsonObject(update);
  if (phase !== 'turn' || message['sessionUpdate'] !== 'agent_message_chunk') return;
  const block = jsonObject(message['content']);
  if (block['type'] === 'resource') {
    const resource = jsonObject(block['resource']);
    if (typeof resource['uri'] !== 'string' || !resource['uri']) return;
    const name = resource['uri'].split(/[?#]/u, 1)[0]?.split('/').at(-1) || 'Agent resource';
    const text = resource['text'];
    const blob = resource['blob'];
    if (typeof text === 'string')
      return { name, mediaType: mediaType(resource['mimeType'], 'text/plain'), text };
    if (encoded(blob)) return { name, mediaType: mediaType(resource['mimeType']), base64: blob };
  }
  if ((block['type'] === 'image' || block['type'] === 'audio') && encoded(block['data'])) {
    const type = mediaType(block['mimeType']);
    return {
      name: `Agent ${block['type']}.${type.split('/')[1]}`,
      mediaType: type,
      base64: block['data'],
    };
  }
}

function mediaType(value: unknown, fallback = 'application/octet-stream'): string {
  return typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9.+-]*\/[A-Za-z0-9][A-Za-z0-9.+-]*$/u.test(value)
    ? value
    : fallback;
}

function encoded(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/u.test(value)
  );
}

export interface AcpFrame {
  taskId: string;
  start: number;
  end: number;
}

/** The stored offsets are UTF-16 offsets, including when a record spans several chunks. */
export function readAcpFrame(db: DatabasePort, { taskId, start, end }: AcpFrame): AcpOutputEntry {
  const chunks = db
    .query(
      `SELECT t.value FROM acp_output AS p JOIN acp_output_text AS t ON t.id=p.text_id
     WHERE p.task_id=? AND p.start>=? AND p.start<? ORDER BY p.start`,
    )
    .all(taskId, start, end) as Array<{ value: string }>;
  const value = chunks.map((chunk) => chunk.value).join('');
  if (value.length !== end - start) throw new Error('Incomplete agent output record');
  return JSON.parse(value) as AcpOutputEntry;
}

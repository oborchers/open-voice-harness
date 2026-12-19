import { parseId } from '../contracts';
import type { MessageId, Record as StateRecord } from '../contracts';
import type { MessageRecordPort, MessageScopeKind } from './ports';
import { jsonObject } from '../json';

/** Only a reciprocal record link identifies a core-owned ask, never arbitrary backend details. */
export function askMessageForRequest(
  store: MessageRecordPort,
  request: StateRecord,
): MessageId | undefined {
  if (!request.id.startsWith('req_')) return;
  const input = jsonObject(jsonObject(request.data)['input'] ?? null);
  const id = jsonObject(input['details'] ?? null)['messageId'];
  if (typeof id !== 'string') return;
  const message = store.record(id);
  if (!message?.id.startsWith('msg_') || message.sessionId !== request.sessionId) return;
  const details = jsonObject(message.data);
  if (details['type'] !== 'ask' || details['requestId'] !== request.id) return;
  return parseId('msg', message.id);
}

export function messageScope(folder: string, kind: MessageScopeKind, principal: string): string {
  return JSON.stringify([kind === 'webhook' ? null : folder, 'message', kind, principal]);
}

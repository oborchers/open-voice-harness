import type { Message, Record as StateRecord } from '../contracts';
import { jsonObject } from '../json';
import { readMessageData } from '../validation';

/** Model retrieval accepts context, without claiming audible playback or answering a question. */
export function acceptRetrievedMessages(
  store: {
    record(id: string): StateRecord | undefined;
    putRecord(record: StateRecord): void;
  },
  ids: readonly string[],
  time: string,
) {
  for (const id of ids) {
    if (!id.startsWith('msg_')) continue;
    const record = store.record(id);
    if (!record || !['queued', 'uncertain'].includes(record.state)) continue;
    const details = readMessageData(record.data);
    if (!details || details.type !== 'notify' || details.callEnded || details.deferred) continue;
    store.putRecord({
      ...record,
      state: 'context_accepted',
      data: { ...jsonObject(record.data), updatedAt: time },
    } as Message);
  }
}

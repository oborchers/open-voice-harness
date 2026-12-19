import type { Message, MessageData, NoticeValidity } from '../contracts';
import { readMessageData } from '../validation';

/** A notice can stop being current without changing the evidence of its delivery. */
export function noticeValidity(
  message: Pick<Message, 'state'>,
  data: MessageData,
  asOf: number,
): NoticeValidity | undefined {
  if (data.type !== 'notify' || data.principal === 'runtime') return;
  if (data.noticeInvalidation) return data.noticeInvalidation.reason;
  const { state } = message;
  if (state === 'superseded' || state === 'withdrawn' || state === 'expired') return state;
  if (data.callEnded || (data.expiresAt !== undefined && Date.parse(data.expiresAt) <= asOf))
    return 'expired';
  return 'current';
}

export function noticeIsCurrent(message: Message, asOf: number): boolean {
  const data = readMessageData(message.data);
  const validity = data && noticeValidity(message, data, asOf);
  return validity === undefined || validity === 'current';
}

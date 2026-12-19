import type { Record as StateRecord } from './contracts';
import type { RequestStorePort, RequestMessageQueryPort } from './request-ports';

/** Keep linked core questions open while expiring abandoned backend requests. */
export function expireUnlinkedRequests(
  store: Pick<RequestStorePort, 'putRecord'>,
  requests: readonly StateRecord[],
  messages: RequestMessageQueryPort,
): void {
  for (const request of requests)
    if (!messages.hasLinkedMessage(request)) store.putRecord({ ...request, state: 'expired' });
}

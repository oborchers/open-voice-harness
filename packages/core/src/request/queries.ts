import type { SessionId, Snapshot } from '../contracts';
import type { Kernel } from '../kernel';
import { openRequests } from '../sqlite-schema';

export function openRequestRecords(
  records: Pick<Kernel, 'matchRecords'>,
  id: SessionId,
): Snapshot['requests'] {
  return records.matchRecords(id, openRequests, [], 'records_open_requests');
}

import type {
  Artifact,
  Attempt,
  Call,
  Message,
  Record as StateRecord,
  Request as ApprovalRequest,
  Task,
} from '@ovh/core/contracts';
import type { AgentTaskStorePort } from '../packages/core/src/agent-task';
import type { confirmTaskNotice } from '../packages/core/src/agent-task/notice';
import type { Artifacts } from '../packages/core/src/artifact/artifacts';
import type { ReadStateStorePort } from '../packages/core/src/inbox';
import type { MessageStorePort, acceptRetrievedMessages } from '../packages/core/src/message';
import type { RequestStorePort } from '../packages/core/src/request/ports';
import type { expireUnlinkedRequests } from '../packages/core/src/request/recovery';
import type { OrphanCallStorePort, ToolCallStorePort } from '../packages/core/src/tool-call/ports';
import type { RemoteMcpJournal } from '../packages/core/src/tool-call/remote-mcp';

// Every write port of a domain takes its own records only.
declare const task: Task;
declare const message: Message;
declare const attempt: Attempt;
declare const request: ApprovalRequest;
declare const call: Call;
declare const artifact: Artifact;
declare const anyRecord: StateRecord;

declare const messages: MessageStorePort;
messages.putRecord(message);
messages.putRecord(attempt);
// @ts-expect-error Message does not write tasks.
messages.putRecord(task);
// @ts-expect-error Message does not write requests.
messages.putRecord(request);
// @ts-expect-error An unnarrowed record can be anything.
messages.putRecord(anyRecord);

declare const retrieval: Parameters<typeof acceptRetrievedMessages>[0];
retrieval.putRecord(message);
// @ts-expect-error Retrieval writes messages only.
retrieval.putRecord(attempt);
// @ts-expect-error Retrieval does not write requests.
retrieval.putRecord(request);

// The inbox has no record write at all. Message accepts what a model fetched.
const inboxWrites: 'putRecord' extends keyof ReadStateStorePort ? true : false = false;
void inboxWrites;

declare const requests: RequestStorePort;
requests.putRecord(request);
// @ts-expect-error Request does not write tasks.
requests.putRecord(task);
// @ts-expect-error Request does not write messages.
requests.putRecord(message);

declare const recovery: Parameters<typeof expireUnlinkedRequests>[0];
recovery.putRecord(request);
// @ts-expect-error Recovery of requests does not write tasks.
recovery.putRecord(task);

declare const tasks: AgentTaskStorePort;
tasks.putRecord(task);
// @ts-expect-error Agent task does not write requests.
tasks.putRecord(request);
// @ts-expect-error Agent task does not write messages.
tasks.putRecord(message);

declare const notice: Parameters<typeof confirmTaskNotice>[0];
notice.putRecord(task);
// @ts-expect-error Confirming a notice writes its task only.
notice.putRecord(message);

declare const calls: ToolCallStorePort;
calls.putRecord(call);
// @ts-expect-error Tool call does not write tasks.
calls.putRecord(task);

declare const orphans: OrphanCallStorePort;
orphans.putRecord(call);
// @ts-expect-error Interrupting orphans writes calls only.
orphans.putRecord(request);

declare const journal: ConstructorParameters<typeof RemoteMcpJournal>[0];
journal.putRecord(call);
// @ts-expect-error The remote task journal writes calls only.
journal.putRecord(task);

declare const artifacts: ConstructorParameters<typeof Artifacts>[0];
artifacts.putRecord(artifact);
// @ts-expect-error Artifact does not write messages.
artifacts.putRecord(message);

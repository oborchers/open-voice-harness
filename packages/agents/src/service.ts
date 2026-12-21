import type {
  AgentAcceptance,
  AgentResult,
  AgentTaskPage,
  JsonValue,
  TaskId,
  TaskText,
} from '@ovh/core/contracts';

export type FolderSelection = { resumeTaskId?: TaskId; workingFolder?: string };

/** Structural service port keeps adapters independent of core implementation. */
export interface AgentToolService {
  list(): JsonValue;
  tasks(offset?: number, forModel?: boolean): Promise<AgentTaskPage>;
  requestCancel(taskId: TaskId): Promise<JsonValue>;
  start(name: string): Promise<JsonValue>;
  submit(
    name: string,
    prompt: TaskText,
    key: string,
    attachments?: import('@ovh/core/contracts').AttachmentId[],
    options?: FolderSelection & { voiceCallId?: string },
  ): AgentAcceptance;
  status(taskId: TaskId, forModel?: boolean): Promise<AgentResult>;
  canSteer(result: Pick<AgentResult, 'taskId' | 'state'>): boolean;
  fetchResult(taskId: TaskId, forModel?: boolean): Promise<AgentResult>;
  acpResult(taskId: TaskId, offset?: number, length?: number): JsonValue;
  cancel(taskId: TaskId): Promise<'requested'>;
  steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void>;
}

import { InputError } from './contracts';
import type {
  AgentBackend,
  AgentExecutionRoute,
  AgentWorkingFolder,
  JsonValue,
  Task,
  TaskId,
  TaskText,
} from './contracts';
import { terminal } from './agent-task-metadata';

type WorkingFolders = (selection?: string) => AgentWorkingFolder;

export interface AgentTargetOptions {
  startTimeoutMs?: number;
  executionRoute?: AgentExecutionRoute;
  workingFolders?: WorkingFolders | undefined;
}

export interface TaskSubmissionOptions {
  owner?: string;
  scope?: string;
  resumeTaskId?: TaskId;
  voiceCallId?: string;
  workingFolder?: string;
}

export function requestFingerprint(
  name: string,
  prompt: TaskText,
  attachments: import('./contracts').AttachmentId[],
  options?: TaskSubmissionOptions,
): string {
  // Keep the original fingerprints for requests that did not select a folder.
  const parts: JsonValue[] = [name, prompt];
  if (attachments.length || options?.resumeTaskId) parts.push(attachments);
  if (options?.resumeTaskId) parts.push(options.resumeTaskId);
  if (options?.workingFolder !== undefined) parts.push({ workingFolder: options.workingFolder });
  return JSON.stringify(parts);
}

export function selectFolder(
  resolve: WorkingFolders | undefined,
  selection?: string,
  inherited?: string,
) {
  if (selection !== undefined && !resolve)
    throw new InputError('Working folder selection is available for local ACP agents');
  if (inherited && selection === undefined)
    return { selection: 'resolved', workingFolder: inherited } as const;
  const folder = resolve?.(selection);
  if (inherited && folder?.selection === 'resolved' && folder.workingFolder !== inherited)
    throw new InputError(`This ACP session can only be continued in ${inherited}`);
  return folder;
}

export function resumeAgentTask(
  task: Task,
  options: {
    name: string;
    target: { backend: AgentBackend; principal: string; workingFolders?: WorkingFolders };
    owner: string | undefined;
  },
) {
  const { name, target, owner } = options;
  const reference = task.data['backendSessionId'];
  if (
    target.backend.capabilities.protocolRevision !== 'acp.v1' ||
    task.data.agent !== name ||
    task.data['principal'] !== target.principal ||
    task.data['requester'] !== owner ||
    (!terminal(task.state) && task.state !== 'unknown') ||
    typeof reference !== 'string' ||
    !reference.trim()
  )
    throw new InputError('ACP session cannot be continued from this task');
  // Older ACP tasks could only use the configured folder.
  if (task.data.workingFolder) return { reference, workingFolder: task.data.workingFolder };
  const defaultFolder = target.workingFolders?.();
  return {
    reference,
    workingFolder:
      defaultFolder?.selection === 'resolved' ? defaultFolder.workingFolder : undefined,
  };
}

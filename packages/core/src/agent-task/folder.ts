import { InputError } from '../contracts';
import type {
  AgentBackend,
  AgentExecutionRoute,
  AgentFolderResolution,
  AgentFolderResolver,
  AgentModelChoice,
  AgentWorkingFolder,
  JsonValue,
  Task,
  TaskId,
  TaskText,
} from '../contracts';
import { terminal } from './metadata';
import type { MailboxOptions } from './mailbox';
import { namedChoice, type RequestedChoice } from './model-choice';

type ResolvedFolder = Extract<AgentFolderResolution, { selection: 'resolved' }>;
type FolderFields = Pick<Task['data'], 'workingFolder' | 'sessionCwd'>;

export interface AgentTargetOptions {
  startTimeoutMs?: number;
  executionRoute?: AgentExecutionRoute;
  model?: string | undefined;
  workingFolders?: AgentFolderResolver | undefined;
  check?: (() => Promise<string>) | undefined;
  /** For an agent without a choice per task: whether it already runs what was named. */
  runsChoice?: ((choice: AgentModelChoice) => boolean) | undefined;
  /** Set for an agent whose tasks a session takes itself. */
  mailbox?: MailboxOptions | undefined;
}

export interface TaskSubmissionOptions {
  owner?: string;
  scope?: string;
  resumeTaskId?: TaskId;
  voiceCallId?: string;
  workingFolder?: string;
  choice?: RequestedChoice;
  /** The sender's name for the subject. */
  topic?: string;
}

export function requestFingerprint(
  name: string,
  prompt: TaskText,
  attachments: import('../contracts').AttachmentId[],
  options?: TaskSubmissionOptions,
): string {
  // Keep the original fingerprints for requests that did not select a folder.
  const parts: JsonValue[] = [name, prompt];
  if (attachments.length || options?.resumeTaskId) parts.push(attachments);
  if (options?.resumeTaskId) parts.push(options.resumeTaskId);
  if (options?.workingFolder !== undefined) parts.push({ workingFolder: options.workingFolder });
  const choice = namedChoice(options?.choice);
  if (choice) parts.push({ choice: { ...choice } });
  if (options?.topic !== undefined) parts.push({ topic: options.topic });
  return JSON.stringify(parts);
}

function selectFolder(
  resolve: AgentFolderResolver | undefined,
  selection?: string,
  inherited?: ResolvedFolder,
) {
  if (selection !== undefined && !resolve)
    throw new InputError('Working folder selection is available for local ACP agents');
  if (inherited && selection === undefined) return inherited;
  const folder = resolve?.(selection);
  if (!inherited || folder?.selection !== 'resolved') return folder;
  if (folder.workingFolder !== inherited.workingFolder)
    throw new InputError(`This ACP session can only be continued in ${inherited.workingFolder}`);
  return inherited;
}

export function previewFolder(
  resolve: AgentFolderResolver | undefined,
  selection?: string,
  inherited?: ResolvedFolder,
): AgentWorkingFolder {
  const folder = selectFolder(resolve, selection, inherited);
  if (!folder) throw new InputError('Working folder selection is available for local ACP agents');
  if (folder.selection === 'ambiguous') return folder;
  return { selection: 'resolved', workingFolder: folder.workingFolder };
}

export function acceptedFolder(
  resolve: AgentFolderResolver | undefined,
  selection?: string,
  inherited?: ResolvedFolder,
): FolderFields {
  const folder = selectFolder(resolve, selection, inherited);
  if (folder?.selection === 'ambiguous')
    throw new InputError(`Choose a working folder: ${folder.candidates.join(', ')}`);
  if (!folder) return {};
  const { workingFolder, sessionCwd } = folder;
  return { workingFolder, ...(sessionCwd ? { sessionCwd } : {}) };
}

export function folderFromTask({ workingFolder, sessionCwd }: FolderFields): FolderFields {
  return workingFolder ? { workingFolder, ...(sessionCwd ? { sessionCwd } : {}) } : {};
}

export function resumeAgentTask(
  task: Task,
  options: {
    name: string;
    target: { backend: AgentBackend; principal: string; workingFolders?: AgentFolderResolver };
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
  const recorded = folderFromTask(task.data);
  const folder = recorded.workingFolder
    ? { selection: 'resolved' as const, ...recorded, workingFolder: recorded.workingFolder }
    : target.workingFolders?.();
  return {
    reference,
    ...(task.data.choice ? { choice: task.data.choice } : {}),
    folder: folder?.selection === 'resolved' ? folder : undefined,
  };
}

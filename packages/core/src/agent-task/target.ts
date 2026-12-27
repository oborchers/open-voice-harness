import type {
  AgentBackend,
  AgentExecutionRoute,
  AgentFolderResolver,
  AgentId,
  AgentModelChoice,
} from '../contracts';
import { acceptedFolder, type AgentTargetOptions } from './folder';
import type { MailboxOptions } from './mailbox';

export interface Target {
  id: AgentId;
  backend: AgentBackend;
  connect: () => Promise<void>;
  check?: () => Promise<string>;
  connection?: Promise<void>;
  ready: boolean;
  principal: string;
  startTimeoutMs: number;
  workingFolders?: AgentFolderResolver;
  executionRoute: AgentExecutionRoute;
  model?: string | undefined;
  runsChoice?: (choice: AgentModelChoice) => boolean;
  mailbox?: MailboxOptions;
  unsubscribe: () => void;
}

export function optionalTarget(options: AgentTargetOptions = {}) {
  const { check, runsChoice, workingFolders, mailbox } = options;
  return {
    ...(check ? { check } : {}),
    ...(runsChoice ? { runsChoice } : {}),
    ...(workingFolders ? { workingFolders } : {}),
    ...(mailbox ? { mailbox } : {}),
  };
}

/** A waiting task belongs to no sender yet; taking it records one. */
export function taskSender(target: Target): { principal?: string } {
  return target.mailbox ? {} : { principal: target.principal };
}

export function inspectTarget(target: Target) {
  return {
    capabilities: target.backend.capabilities,
    executionRoute: target.executionRoute,
    workingFolder: acceptedFolder(target.workingFolders, undefined).workingFolder,
    check: target.check,
  };
}

import type {
  AgentBackend,
  AgentExecutionRoute,
  AgentFolderResolver,
  AgentId,
  AgentModelChoice,
} from '../contracts';
import { acceptedFolder } from './folder';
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

export function inspectTarget(target: Target) {
  return {
    capabilities: target.backend.capabilities,
    executionRoute: target.executionRoute,
    workingFolder: acceptedFolder(target.workingFolders, undefined).workingFolder,
    check: target.check,
  };
}

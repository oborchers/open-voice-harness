import type { Store } from '@ovh/core';
import type { AgentSubmission } from '@ovh/core/contracts';
import type { AgentJobs } from '../../ingress/mcp-jobs';
import type { AgentMailbox } from '../../ingress/mailbox-api';
import type { agentAdmission } from '../agent-admission';
import { agentJobs } from '../agent-jobs';
import { agentMailbox } from '../agent-mailbox';
import type { configuration } from '../configuration';
import type { conversationRuntimes } from '../conversation-runtimes';
import { messageRouting } from '../message-routing';
import type { createOwnedRuntime } from './owned-runtime';

type Runtimes = ReturnType<typeof conversationRuntimes<ReturnType<typeof createOwnedRuntime>>>;

export interface SharedServices {
  routing: ReturnType<typeof messageRouting>;
  jobs: AgentJobs;
  mailbox: AgentMailbox;
}

/** What works across the conversations of the folder. */
export function sharedServices(
  loaded: ReturnType<typeof configuration>,
  store: Store,
  runtimes: Runtimes,
  admission: ReturnType<typeof agentAdmission>,
): SharedServices {
  const { cwd: folder } = loaded;
  const { profile } = loaded.config.values;
  return {
    routing: messageRouting({
      store,
      folder,
      current: runtimes.id,
      load: runtimes.load,
      readVoiceStatus: (id) => runtimes.peek(id)?.audio.voiceStatus,
      use: runtimes.use,
    }),
    jobs: agentJobs({ store, folder, profile, current: runtimes.id, use: runtimes.use }),
    mailbox: agentMailbox({
      store,
      folder,
      profile,
      use: runtimes.use,
      ready: (taskId) => admission.ready({ taskId } as AgentSubmission),
    }),
  };
}

/** For the runtimes, which exist before the services that reach across them. */
export function deferredServices(services: () => SharedServices): SharedServices {
  return {
    routing: {
      voiceTarget: (...args) => services().routing.voiceTarget(...args),
      readVoiceStatus: (id) => services().routing.readVoiceStatus(id),
      owner: (id) => services().routing.owner(id),
      route: (...args) => services().routing.route(...args),
      status: (taskId, principal) => services().routing.status(taskId, principal),
    },
    jobs: {
      external: (id) => services().jobs.external(id),
      submit: (...args) => services().jobs.submit(...args),
      read: (...args) => services().jobs.read(...args),
      snapshot: (...args) => services().jobs.snapshot(...args),
      cancel: (...args) => services().jobs.cancel(...args),
    },
    mailbox: {
      agentFor: (sender) => services().mailbox.agentFor(sender),
      take: (...args) => services().mailbox.take(...args),
      report: (...args) => services().mailbox.report(...args),
      turn: (...args) => services().mailbox.turn(...args),
    },
  };
}
